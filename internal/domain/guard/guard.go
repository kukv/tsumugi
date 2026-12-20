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
}

// Decision は判定の結果。Deny のときだけ Reason に利用者へ見せる理由が入る。
type Decision struct {
	Deny   bool
	Reason string
}

const reasonBranch = "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"

// Decide は worktree の外のファイル編集と、ブランチの切り替えを拒否する。
// resolve はシンボリックリンクを解いた実パスを返す（ファイルシステムに触れる処理を呼び出し側に任せ、判定を純粋に保つ）。
func Decide(r Request, worktree fspath.Abs, resolve func(string) string) Decision {
	switch r.Tool {
	case "Edit", "Write", "MultiEdit", "NotebookEdit":
		return decideEdit(r, worktree, resolve)
	case "Bash":
		if bashSwitchesBranch(r.Command) {
			return Decision{Deny: true, Reason: reasonBranch}
		}
	}
	return Decision{}
}

func decideEdit(r Request, worktree fspath.Abs, resolve func(string) string) Decision {
	p := r.Path
	if !filepath.IsAbs(p) {
		p = filepath.Join(r.Cwd, p)
	}
	resolved := resolve(filepath.Clean(p))
	root := resolve(worktree.String())
	if resolved == root || strings.HasPrefix(resolved, strings.TrimSuffix(root, string(filepath.Separator))+string(filepath.Separator)) {
		return Decision{}
	}
	return Decision{Deny: true, Reason: "tsumugi: 担当の worktree（" + worktree.String() + "）の外のファイルは編集できません。"}
}

// bashSwitchesBranch は、コマンドを ; && || | 改行で区切った各部分に git worktree / switch / checkout があるかを見る。
// シェルの完全な構文解析はせず、引用符の中までは見ない（ベストエフォート）。
func bashSwitchesBranch(command string) bool {
	segments := strings.FieldsFunc(strings.NewReplacer("&&", "\n", "||", "\n", ";", "\n", "|", "\n").Replace(command), func(r rune) bool { return r == '\n' })
	for _, seg := range segments {
		words := strings.Fields(seg)
		if len(words) == 0 || words[0] != "git" {
			continue
		}
		i := 1
		for i < len(words) && strings.HasPrefix(words[i], "-") {
			if words[i] == "-C" || words[i] == "-c" {
				i++
			}
			i++
		}
		if i >= len(words) {
			continue
		}
		switch words[i] {
		case "worktree", "switch":
			return true
		case "checkout":
			if !slices.Contains(words[i+1:], "--") {
				return true
			}
		}
	}
	return false
}
