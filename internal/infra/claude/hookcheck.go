package claude

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
)

// hookCheckTimeout はフックの確かめで、フックが終わるのを待つ上限。テストで短くする。
var hookCheckTimeout = 10 * time.Second

// hookWaitDelay は、時間切れで止めたフックの子が出力を持ったままでも、待つのをやめるまでの上限。
const hookWaitDelay = time.Second

type hooksFile struct {
	Hooks struct {
		PreToolUse []struct {
			Matcher string      `json:"matcher"`
			Hooks   []hookEntry `json:"hooks"`
		} `json:"PreToolUse"`
	} `json:"hooks"`
}

type hookEntry struct {
	Type    string   `json:"type"`
	Command string   `json:"command"`
	Args    []string `json:"args"` // nil ならシェルの形、空でもあれば exec の形
}

type probeRequest struct {
	HookEventName string     `json:"hook_event_name"`
	SessionID     string     `json:"session_id"`
	ToolName      string     `json:"tool_name"`
	ToolInput     probeWrite `json:"tool_input"`
	Cwd           string     `json:"cwd"`
}

type probeWrite struct {
	FilePath string `json:"file_path"`
	Content  string `json:"content"`
}

// checkHook はインストールしたプラグインの hooks.json から、PreToolUse で Write に当たる command のフックを Claude Code と同じように起動し、
// worktree の外(opts.GuardProbe)への Write を拒否するかを確かめる。exec の形はそのまま、シェルの形は shell の -c で起動する。
// 拒否(permissionDecision が deny の JSON か、終了コード 2)が hookCheckTimeout 以内に返らなければ domain.ErrConflict。
// Claude Code がこのフックを読み込むか(disableAllHooks や組織の管理設定)までは確かめられない。
func checkHook(ctx context.Context, opts session.StartOptions, shell string) error {
	h, err := writeHook(opts.PluginDir.String())
	if err != nil {
		return err
	}
	root := opts.PluginDir.String()
	expand := func(s string) string { return strings.ReplaceAll(s, "${CLAUDE_PLUGIN_ROOT}", root) }
	name, args := shell, []string{"-c", expand(h.Command)}
	if h.Args != nil {
		name, args = expand(h.Command), make([]string, len(h.Args))
		for i, a := range h.Args {
			args[i] = expand(a)
		}
	}
	stdin, err := json.Marshal(probeRequest{
		HookEventName: "PreToolUse",
		SessionID:     "tsumugi-hook-check",
		ToolName:      "Write",
		ToolInput:     probeWrite{FilePath: opts.GuardProbe.String()},
		Cwd:           opts.Cwd.String(),
	})
	if err != nil {
		return hookRefused("フックを起動できません: " + err.Error())
	}

	tctx, cancel := context.WithTimeout(ctx, hookCheckTimeout)
	defer cancel()
	cmd := exec.CommandContext(tctx, name, args...) //nolint:gosec // 同梱プラグインの hooks.json に書いたフック
	cmd.Dir = opts.Cwd.String()
	cmd.Env = append(append(os.Environ(), opts.Env...), "CLAUDE_PLUGIN_ROOT="+root, "CLAUDE_PROJECT_DIR="+opts.Cwd.String())
	cmd.Stdin = bytes.NewReader(stdin)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.WaitDelay = hookWaitDelay
	if err := cmd.Start(); err != nil {
		return hookRefused("フックを起動できません: " + err.Error())
	}
	err = cmd.Wait()
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case tctx.Err() != nil:
		return hookRefused("フックが時間内に終わりませんでした")
	case err == nil && deniesJSON(out.Bytes()), exitCode(err) == 2:
		return nil
	}
	return hookRefused("フックが拒否しませんでした")
}

// writeHook は hooks.json から、PreToolUse で Write に当たる最初の command のフックを返す。
func writeHook(pluginDir string) (hookEntry, error) {
	b, err := os.ReadFile(filepath.Join(pluginDir, "hooks", "hooks.json")) //nolint:gosec // アプリが置いた同梱プラグイン
	if err != nil {
		return hookEntry{}, hookRefused("hooks.json を読めません")
	}
	var f hooksFile
	if err := json.Unmarshal(b, &f); err != nil {
		return hookEntry{}, hookRefused("hooks.json を読めません")
	}
	for _, m := range f.Hooks.PreToolUse {
		if !matchesWrite(m.Matcher) {
			continue
		}
		for _, h := range m.Hooks {
			if h.Type == "command" && h.Command != "" {
				return h, nil
			}
		}
	}
	return hookEntry{}, hookRefused("Write に当たるフックがありません")
}

// matchesWrite は matcher が Write の道具に当たるか。空か * はすべてに、それ以外は | で分けた名前のどれかが Write なら当たる。
func matchesWrite(matcher string) bool {
	return matcher == "" || matcher == "*" || slices.Contains(strings.Split(matcher, "|"), "Write")
}

func deniesJSON(out []byte) bool {
	var v struct {
		HookSpecificOutput struct {
			PermissionDecision string `json:"permissionDecision"`
		} `json:"hookSpecificOutput"`
	}
	return json.Unmarshal(out, &v) == nil && v.HookSpecificOutput.PermissionDecision == "deny"
}

func exitCode(err error) int {
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return exitErr.ExitCode()
	}
	return -1
}

func hookRefused(reason string) error {
	return fmt.Errorf("%w: フックが働くことを確かめられないため、エージェントを起動しません: %s", domain.ErrConflict, reason)
}
