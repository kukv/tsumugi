// Package guard は PreToolUse フックで、エージェントの道具の呼び出しを拒否するかを判定する。
package guard

import (
	"path/filepath"
	"slices"
	"strings"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// Request は CLI から届いた道具の呼び出しの生の値。
// Path は Edit / Write / MultiEdit の file_path か、NotebookEdit の notebook_path。
type Request struct {
	Tool, Path, Command, Cwd string
	// Detached は worktree にまだブランチが無いか。
	Detached bool
}

// Decision は判定の結果。Deny のときだけ Reason に利用者へ見せる理由が入る。
type Decision struct {
	Deny   bool
	Reason string
}

const (
	reasonBranch    = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"
	reasonNoBranch  = "tsumugi: まだブランチがありません。変更の内容に合う名前を付けて ws_branch を呼び、ブランチを切ってからやり直してください。"
	reasonEmptyPath = "tsumugi: 編集するファイルのパスが分かりません。"
	reasonSibling   = "tsumugi: 同じタスクのほかの worktree には触れません。"
)

// Decide は worktree の外のファイル編集と、ブランチの切り替えと、同じタスクのほかの worktree を指すコマンドを拒否する。
// ブランチがまだ無いあいだ（r.Detached）は、worktree の中の編集とコミットも拒否し、ws_branch を使うよう伝える。
// taskDir はタスクのディレクトリ。ゼロ値なら、ほかの worktree を指すかは見ない。
// resolve はシンボリックリンクを解いた実パスを返す（ファイルシステムに触れる処理を呼び出し側に任せ、判定を純粋に保つ）。
// resolve には .. を字面でたたむ前のパスを渡す（リンクの先で .. をたどるため）。
func Decide(r Request, worktree, taskDir fspath.Abs, resolve func(string) string) Decision {
	switch r.Tool {
	case "Edit", "Write", "MultiEdit", "NotebookEdit":
		return decideEdit(r, worktree, resolve)
	case "Bash":
		if bashRunsGit(r.Command, usesWorktree) {
			return Decision{Deny: true, Reason: reasonBranch}
		}
		if bashRunsGit(r.Command, switchesBranch) {
			if r.Detached {
				return Decision{Deny: true, Reason: reasonNoBranch}
			}
			return Decision{Deny: true, Reason: reasonBranch}
		}
		if !taskDir.IsZero() && bashTouchesSibling(r.Command, worktree, taskDir) {
			return Decision{Deny: true, Reason: reasonSibling}
		}
		if r.Detached && bashRunsGit(r.Command, commits) {
			return Decision{Deny: true, Reason: reasonNoBranch}
		}
	}
	return Decision{}
}

// pathTerminators はコマンドの中でパスの終わりとみなす文字。: , = は `docker -v <パス>:/app` や `--mount source=<パス>,target=…` の区切り。
const pathTerminators = " \t\n'\"`;|&()<>:,="

// bashTouchesSibling は、コマンドの中の taskDir/ で始まるパスのどれかが、自分の worktree の外を指すかを見る。
// パスは字面で比べ（シンボリックリンクは解かない）、相対パスは見ない（ベストエフォート）。
func bashTouchesSibling(command string, worktree, taskDir fspath.Abs) bool {
	sep := string(filepath.Separator)
	prefix := taskDir.String() + sep
	for rest := command; ; {
		i := strings.Index(rest, prefix)
		if i < 0 {
			return false
		}
		rest = rest[i:]
		// taskDir 自体に空白などが含まれることがあるので、終わりは taskDir/ の後ろから探す
		end := len(rest)
		if j := strings.IndexAny(rest[len(prefix):], pathTerminators); j >= 0 {
			end = len(prefix) + j
		}
		p := filepath.Clean(rest[:end])
		rest = rest[len(prefix):]
		// タスクのディレクトリそのものと、.. で外へ出たものは見ない
		if !strings.HasPrefix(p, prefix) {
			continue
		}
		if p != worktree.String() && !strings.HasPrefix(p, worktree.String()+sep) {
			return true
		}
	}
}

func decideEdit(r Request, worktree fspath.Abs, resolve func(string) string) Decision {
	if r.Path == "" {
		return Decision{Deny: true, Reason: reasonEmptyPath}
	}
	p := r.Path
	if !filepath.IsAbs(p) {
		// filepath.Join は .. をたたんでしまうので、つなぐだけにする
		p = r.Cwd + string(filepath.Separator) + p
	}
	resolved := filepath.Clean(resolve(p))
	root := filepath.Clean(resolve(worktree.String()))
	if resolved == root || strings.HasPrefix(resolved, strings.TrimSuffix(root, string(filepath.Separator))+string(filepath.Separator)) {
		if r.Detached {
			return Decision{Deny: true, Reason: reasonNoBranch}
		}
		return Decision{}
	}
	return Decision{Deny: true, Reason: "tsumugi: 担当の worktree（" + worktree.String() + "）の外のファイルは編集できません。"}
}

// segmentSeparators はコマンドを区切る記号。長いものを先に置く（strings.Replacer は引数の順に比べる）。
var segmentSeparators = strings.NewReplacer(
	"&&", "\n", "||", "\n", "$(", "\n",
	";", "\n", "|", "\n", "&", "\n", "(", "\n", ")", "\n", "`", "\n", "{", "\n", "}", "\n",
)

// wrappers は後ろのコマンドをそのまま動かす前置きのコマンド。
var wrappers = map[string]bool{"env": true, "command": true, "exec": true, "nohup": true, "time": true, "sudo": true}

// gitValueOptions は次の語を値に取る git の大域オプション。
var gitValueOptions = map[string]bool{"-C": true, "-c": true, "--git-dir": true, "--work-tree": true, "--namespace": true, "--exec-path": true}

// bashRunsGit は、コマンドを ; && || | & ( ) $( ` { } 改行で区切った各部分に、match に当てはまる git の呼び出しがあるかを見る。
// シェルの完全な構文解析はせず、引用符の中までは見ない（ベストエフォート）。
func bashRunsGit(command string, match func(sub string, args []string) bool) bool {
	for _, seg := range strings.Split(segmentSeparators.Replace(command), "\n") {
		if match(gitCommand(strings.Fields(seg))) {
			return true
		}
	}
	return false
}

// gitCommand は 1 つのコマンドの語の列から、git の副コマンドとその引数を取り出す。git の呼び出しでなければ sub は空。
func gitCommand(words []string) (sub string, args []string) {
	i := 0
	// 先頭の NAME=value と、前置きのコマンド（とそのオプション）を飛ばす
	for i < len(words) && (isAssignment(words[i]) || wrappers[words[i]] || strings.HasPrefix(words[i], "-")) {
		i++
	}
	if i >= len(words) || filepath.Base(words[i]) != "git" {
		return "", nil
	}
	i++
	for i < len(words) && strings.HasPrefix(words[i], "-") {
		if gitValueOptions[words[i]] {
			i++
		}
		i++
	}
	if i >= len(words) {
		return "", nil
	}
	return words[i], words[i+1:]
}

func usesWorktree(sub string, _ []string) bool { return sub == "worktree" }

// switchesBranch は git の副コマンドがブランチを切り替えるかを見る。
func switchesBranch(sub string, args []string) bool {
	switch sub {
	case "switch":
		return true
	case "checkout":
		// ファイルを戻す形（-- のあとにパスがある）だけを許す
		sep := slices.Index(args, "--")
		return sep < 0 || sep == len(args)-1
	}
	return false
}

// commits は git の副コマンドがコミットを作るかを見る。
func commits(sub string, args []string) bool {
	switch sub {
	case "commit":
		return true
	case "merge", "cherry-pick", "revert", "am":
		// 途中でやめる形はコミットを作らない。止めると、衝突したあとに抜け出せなくなる
		return len(args) == 0 || (args[0] != "--abort" && args[0] != "--quit")
	}
	return false
}

// isAssignment は NAME=value の形の語か（環境変数の前置き）を返す。
func isAssignment(w string) bool {
	name, _, ok := strings.Cut(w, "=")
	if !ok || name == "" {
		return false
	}
	for i, r := range name {
		if r != '_' && (r < 'A' || r > 'Z') && (r < 'a' || r > 'z') && (i == 0 || r < '0' || r > '9') {
			return false
		}
	}
	return true
}
