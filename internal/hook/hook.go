// Package hook は `tsumugi hook`（Claude Code の PreToolUse フック）の入口。
// stdin の JSON を guard で判定し、拒否のときだけ stdout に理由を書く。
package hook

import (
	"encoding/json"
	"io"
	"path/filepath"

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
	path := in.ToolInput.FilePath
	if path == "" {
		path = in.ToolInput.NotebookPath
	}
	d := guard.Decide(guard.Request{Tool: in.ToolName, Path: path, Command: in.ToolInput.Command, Cwd: in.Cwd}, worktree, resolveRealPath)
	if d.Deny {
		deny(stdout, d.Reason)
	}
	return 0
}

func deny(w io.Writer, reason string) {
	out := map[string]any{"hookSpecificOutput": map[string]any{
		"hookEventName":            "PreToolUse",
		"permissionDecision":       "deny",
		"permissionDecisionReason": reason,
	}}
	_ = json.NewEncoder(w).Encode(out)
}

// resolveRealPath は存在する一番深い親まで EvalSymlinks し、残りをつなげる。
// まだ無いファイルへの書き込みでも、親のシンボリックリンクで worktree の外へ出ないかを見られる。
func resolveRealPath(p string) string {
	rest := ""
	cur := filepath.Clean(p)
	for {
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			return filepath.Join(resolved, rest)
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return filepath.Join(cur, rest)
		}
		rest = filepath.Join(filepath.Base(cur), rest)
		cur = parent
	}
}
