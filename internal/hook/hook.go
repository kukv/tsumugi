// Package hook は `tsumugi hook`（Claude Code の PreToolUse フック）の入口。
// stdin の JSON を guard で判定し、拒否のときだけ stdout に理由を書く。
package hook

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/guard"
)

type input struct {
	ToolName  string `json:"tool_name"`
	ToolInput struct {
		FilePath     string `json:"file_path"`
		NotebookPath string `json:"notebook_path"`
		Command      string `json:"command"`
	} `json:"tool_input"`
	Cwd string `json:"cwd"`
}

// Run は終了コードを返す。判定がどうでも 0（拒否は stdout の JSON で伝える）。
// 許可のときは何も書かない。allow を返すと利用者の権限設定を飛ばしてしまうため。
func Run(stdin io.Reader, stdout io.Writer, getenv func(string) string) int {
	if getenv("WS_ROLE") != "agent" {
		return 0
	}
	var in input
	if err := json.NewDecoder(stdin).Decode(&in); err != nil {
		return 0
	}
	worktree, err := fspath.NewAbs(getenv("WS_WORKTREE"))
	if err != nil {
		deny(stdout, "tsumugi: 担当の worktree が分かりません。")
		return 0
	}
	// WS_TASK_DIR が無ければ、ゼロ値のまま渡し、ほかの worktree を指すかは見ない。あるのに壊れていれば拒否する
	var taskDir fspath.Abs
	if raw := getenv("WS_TASK_DIR"); raw != "" {
		if taskDir, err = fspath.NewAbs(raw); err != nil {
			deny(stdout, "tsumugi: タスクのディレクトリが分かりません。")
			return 0
		}
	}
	path := in.ToolInput.FilePath
	if path == "" {
		path = in.ToolInput.NotebookPath
	}
	d := guard.Decide(guard.Request{Tool: in.ToolName, Path: path, Command: in.ToolInput.Command, Cwd: in.Cwd, Detached: detached(worktree)}, guard.Scope{Worktree: worktree.String(), TaskDir: taskDir.String()}, resolveRealPath)
	if d.Deny {
		deny(stdout, d.Reason)
	}
	return 0
}

// detached は worktree にまだブランチが無いかを、git のファイルだけを見て返す。
// アプリを閉じたままターミナルで続けているときも同じに働くよう、アプリにも git にも聞かない。
// 読めないときは「ある」とみなし、止めない。
func detached(worktree fspath.Abs) bool {
	dotGit, err := os.ReadFile(filepath.Join(worktree.String(), ".git"))
	if err != nil {
		return false
	}
	gitDir, ok := strings.CutPrefix(strings.TrimRight(string(dotGit), "\r\n"), "gitdir: ")
	if !ok {
		return false
	}
	if !filepath.IsAbs(gitDir) {
		gitDir = filepath.Join(worktree.String(), gitDir)
	}
	head, err := os.ReadFile(filepath.Join(gitDir, "HEAD")) //nolint:gosec // 担当の worktree の .git が指す先を読むだけ
	if err != nil || strings.HasPrefix(string(head), "ref: ") {
		return false
	}
	// rebase・am・bisect の途中も HEAD はブランチを指さないが、作業の途中なので止めない
	for _, name := range []string{"rebase-merge", "rebase-apply", "BISECT_LOG"} {
		if _, err := os.Stat(filepath.Join(gitDir, name)); !errors.Is(err, fs.ErrNotExist) { //nolint:gosec // 担当の worktree の .git が指す先を見るだけ
			return false
		}
	}
	return true
}

func deny(w io.Writer, reason string) {
	out := map[string]any{"hookSpecificOutput": map[string]any{
		"hookEventName":            "PreToolUse",
		"permissionDecision":       "deny",
		"permissionDecisionReason": reason,
	}}
	_ = json.NewEncoder(w).Encode(out)
}

// maxLinks はたどるシンボリックリンクの上限。リンクの輪で止まらなくならないようにする(OS の ELOOP と同じ程度)。
const maxLinks = 40

// resolveRealPath は p を先頭から 1 要素ずつたどり、シンボリックリンクを解いた実パスを返す。
// .. はそこまでのリンクを解いてからたどる。リンクの先が無くても(切れたリンクでも)指す先のパスをたどり、
// まだ無い要素は字面のままつなぐ。まだ無いファイルへの書き込みでも、リンク越しに worktree の外へ出ないかを見られる。
// Windows ではボリューム(C: や \\srv\share)から始め、/ で区切った書き方も受ける。
// リンクの先を読めないときと、たどるリンクが maxLinks を超えたときは、どの worktree とも一致しない "" を返す(拒否に倒す)。
func resolveRealPath(p string) string {
	if !filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	p = filepath.FromSlash(p)
	sep := string(filepath.Separator)
	vol := filepath.VolumeName(p)
	resolved := vol + sep
	todo := strings.Split(p[len(vol):], sep)
	links := 0
	for len(todo) > 0 {
		elem := todo[0]
		todo = todo[1:]
		switch elem {
		case "", ".":
			continue
		case "..":
			resolved = filepath.Dir(resolved)
			continue
		}
		next := filepath.Join(resolved, elem)
		fi, err := os.Lstat(next)
		// Windows のジャンクションは ModeSymlink でなく ModeIrregular になるので、そちらも Readlink を試す
		isLink := err == nil && fi.Mode()&fs.ModeSymlink != 0
		if !isLink && (err != nil || fi.Mode()&fs.ModeIrregular == 0) {
			// 無い要素とふつうの要素はそのままつなぐ
			resolved = next
			continue
		}
		target, err := os.Readlink(next)
		if err != nil && !isLink {
			// 読めない特殊なファイル(ジャンクションでないもの)は、ふつうの要素として扱う
			resolved = next
			continue
		}
		links++
		if err != nil || links > maxLinks {
			return ""
		}
		target = filepath.FromSlash(target)
		switch vol := filepath.VolumeName(target); {
		case filepath.IsAbs(target):
			// 絶対のリンク先は、そのボリュームから始め直す
			resolved = vol + sep
			target = target[len(vol):]
		case vol != "":
			// ドライブの相対(C:x)は分からない形なので、たどるのをやめて、worktree の外とみなされる形(C:x\...)で返す
			return filepath.Join(append([]string{target}, todo...)...)
		case strings.HasPrefix(target, sep):
			// 根からの相対(\foo)は、今のボリュームの根から始め直す(filepath.EvalSymlinks と同じ)
			resolved = filepath.VolumeName(resolved) + sep
		}
		// 相対のリンクはリンクのある場所(resolved)から解く
		todo = append(strings.Split(target, sep), todo...)
	}
	return resolved
}
