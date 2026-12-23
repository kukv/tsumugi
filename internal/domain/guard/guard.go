// Package guard は PreToolUse フックで、エージェントの道具の呼び出しを拒否するかを判定する。
package guard

import (
	"slices"
	"strings"
)

// Request は CLI から届いた道具の呼び出しの生の値。
// Path は Edit / Write / MultiEdit の file_path か、NotebookEdit の notebook_path。
type Request struct {
	Tool, Path, Command, Cwd string
	// Detached は worktree にまだブランチが無いか。
	Detached bool
}

// Scope はエージェントが触れてよい範囲。hook が fspath.Abs で検証してから文字列で渡す
// (fspath.Abs は動いている OS で絶対パスかを決めるので、Mac 上で Windows の書き方を確かめられないため)。
// TaskDir はタスクのディレクトリ。空なら、ほかの worktree を指すかは見ない。
type Scope struct {
	Worktree, TaskDir string
}

// Decision は判定の結果。Deny のときだけ Reason に利用者へ見せる理由が入る。
type Decision struct {
	Deny   bool
	Reason string
}

const (
	reasonBranch     = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"
	reasonNoBranch   = "tsumugi: まだブランチがありません。変更の内容に合う名前を付けて ws_branch を呼び、ブランチを切ってからやり直してください。"
	reasonEmptyPath  = "tsumugi: 編集するファイルのパスが分かりません。"
	reasonSibling    = "tsumugi: 同じタスクのほかの worktree には触れません。"
	reasonPowerShell = "tsumugi: PowerShell の道具は使えません。Bash を使ってください。"
	reasonTilde      = "tsumugi: ~ で始まるパスは使えません。絶対パスか、worktree からの相対パスで指定してください。"
)

// Decide は worktree の外のファイル編集と、ブランチの切り替えと、同じタスクのほかの worktree を指すコマンドを拒否する。
// ブランチがまだ無いあいだ（r.Detached）は、worktree の中の編集とコミットも拒否し、ws_branch を使うよう伝える。
// PowerShell の道具は、ガードがそのコマンドを見ないので、書き方に関わらず拒否する。
// パスの書き方は StyleOf(s.Worktree) で決める。
// resolve はシンボリックリンクを解いた実パスを返す（ファイルシステムに触れる処理を呼び出し側に任せ、判定を純粋に保つ）。
// resolve には Canon した、.. を字面でたたむ前のパスを渡す（リンクの先で .. をたどるため）。たどりきれないときは "" を返す（拒否する）。
func Decide(r Request, s Scope, resolve func(string) string) Decision {
	style := StyleOf(s.Worktree)
	switch r.Tool {
	case "Edit", "Write", "MultiEdit", "NotebookEdit":
		return decideEdit(r, s.Worktree, style, resolve)
	case "PowerShell":
		return Decision{Deny: true, Reason: reasonPowerShell}
	case "Bash":
		if bashRunsGit(r.Command, style, usesWorktree) {
			return Decision{Deny: true, Reason: reasonBranch}
		}
		if bashRunsGit(r.Command, style, switchesBranch) {
			if r.Detached {
				return Decision{Deny: true, Reason: reasonNoBranch}
			}
			return Decision{Deny: true, Reason: reasonBranch}
		}
		if s.TaskDir != "" && bashTouchesSibling(r.Command, s, style) {
			return Decision{Deny: true, Reason: reasonSibling}
		}
		if r.Detached && bashRunsGit(r.Command, style, commits) {
			return Decision{Deny: true, Reason: reasonNoBranch}
		}
	}
	return Decision{}
}

// pathTerminators はコマンドの中でパスの終わりとみなす文字。: , = は `docker -v <パス>:/app` や `--mount source=<パス>,target=…` の区切り。
const pathTerminators = " \t\n'\"`;|&()<>:,="

// bashTouchesSibling は、コマンドの中の taskDir/ で始まるパスのどれかが、自分の worktree の外を指すかを見る。
// パスは字面で比べ（シンボリックリンクは解かない）、相対パスは見ない（ベストエフォート）。
// Windows の書き方では、コマンドの写しの区切りと大文字と小文字をそろえ、C:/... と Git Bash の /c/... の両方の書き方で探す。
func bashTouchesSibling(command string, s Scope, style PathStyle) bool {
	command = style.foldCommand(command)
	taskKey := dirPrefix(style.foldKey(s.TaskDir))
	wtKey := style.foldKey(s.Worktree)
	for _, prefix := range style.spellings(taskKey) {
		for rest := command; ; {
			i := strings.Index(rest, prefix)
			if i < 0 {
				break
			}
			rest = rest[i:]
			// taskDir 自体に空白などが含まれることがあるので、終わりは taskDir/ の後ろから探す
			end := len(rest)
			if j := strings.IndexAny(rest[len(prefix):], pathTerminators); j >= 0 {
				end = len(prefix) + j
			}
			p := style.foldKey(rest[:end])
			rest = rest[len(prefix):]
			// タスクのディレクトリそのものと、.. で外へ出たものは見ない
			if !strings.HasPrefix(p, taskKey) {
				continue
			}
			if p != wtKey && !strings.HasPrefix(p, dirPrefix(wtKey)) {
				return true
			}
		}
	}
	return false
}

func decideEdit(r Request, worktree string, style PathStyle, resolve func(string) string) Decision {
	if r.Path == "" {
		return Decision{Deny: true, Reason: reasonEmptyPath}
	}
	outside := Decision{Deny: true, Reason: "tsumugi: 担当の worktree（" + worktree + "）の外のファイルは編集できません。"}
	p := r.Path
	// ~ は誰が展開するか分からないので、相対として Cwd とつながない
	if strings.HasPrefix(p, "~") {
		return Decision{Deny: true, Reason: reasonTilde}
	}
	if !style.IsAbs(p) {
		// 分からない書き方（Windows の /tmp/x、\Users\...、C:x）は黙って通さない
		if !style.isRelative(p) {
			return outside
		}
		// path.Join は .. をたたんでしまうので、つなぐだけにする
		p = r.Cwd + "/" + p
		if !style.IsAbs(p) {
			return outside
		}
	}
	realPath, realRoot := resolve(style.Canon(p)), resolve(style.Canon(worktree))
	if realPath == "" || realRoot == "" {
		return outside
	}
	resolved, root := style.Key(realPath), style.Key(realRoot)
	if resolved == root || strings.HasPrefix(resolved, dirPrefix(root)) {
		if r.Detached {
			return Decision{Deny: true, Reason: reasonNoBranch}
		}
		return Decision{}
	}
	return outside
}

// dirPrefix は Key の形のディレクトリの下を表す前置き（末尾が / のもの）を返す。
func dirPrefix(key string) string { return strings.TrimSuffix(key, "/") + "/" }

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
func bashRunsGit(command string, style PathStyle, match func(sub string, args []string) bool) bool {
	for _, seg := range strings.Split(segmentSeparators.Replace(command), "\n") {
		if match(gitCommand(strings.Fields(seg), style)) {
			return true
		}
	}
	return false
}

// gitCommand は 1 つのコマンドの語の列から、git の副コマンドとその引数を取り出す。git の呼び出しでなければ sub は空。
func gitCommand(words []string, style PathStyle) (sub string, args []string) {
	i := 0
	// 先頭の NAME=value と、前置きのコマンド（とそのオプション）を飛ばす
	for i < len(words) && (isAssignment(words[i]) || wrappers[words[i]] || strings.HasPrefix(words[i], "-")) {
		i++
	}
	if i >= len(words) || !style.isGit(words[i]) {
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
