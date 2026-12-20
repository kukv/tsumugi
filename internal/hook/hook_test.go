package hook

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestResolveRealPath(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}

	t.Run("まだ無いパスは存在する親まで解決して残りをつなぐ", func(t *testing.T) {
		got := resolveRealPath(filepath.Join(root, "a", "b", "c.txt"))
		if want := filepath.Join(root, "a", "b", "c.txt"); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("外を指すシンボリックリンク越しは実体のパスになる", func(t *testing.T) {
		outside := filepath.Join(root, "outside")
		if err := os.MkdirAll(outside, 0o755); err != nil {
			t.Fatal(err)
		}
		wt := filepath.Join(root, "wt")
		if err := os.MkdirAll(wt, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outside, filepath.Join(wt, "link")); err != nil {
			t.Fatal(err)
		}
		got := resolveRealPath(filepath.Join(wt, "link", "new.txt"))
		if want := filepath.Join(outside, "new.txt"); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("/var と /private/var の揺れを吸収する", func(t *testing.T) {
		dir := t.TempDir()
		if resolveRealPath(filepath.Join(dir, "x")) != resolveRealPath(filepath.Join(resolveRealPath(dir), "x")) {
			t.Fatalf("同じ場所なのに結果が違う: %q", dir)
		}
	})
}

func run(t *testing.T, stdin string, env map[string]string) string {
	t.Helper()
	var out strings.Builder
	code := Run(strings.NewReader(stdin), &out, func(k string) string { return env[k] })
	if code != 0 {
		t.Fatalf("exit = %d, want 0", code)
	}
	return out.String()
}

func TestRunWritesDenyJSON(t *testing.T) {
	wt, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	agentEnv := map[string]string{"WS_ROLE": "agent", "WS_WORKTREE": wt}
	bash := func(cmd string) string {
		return `{"tool_name":"Bash","tool_input":{"command":"` + cmd + `"},"cwd":"` + wt + `"}`
	}

	t.Run("拒否", func(t *testing.T) {
		got := run(t, bash("git switch main"), agentEnv)
		want := `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"}}` + "\n"
		if got != want {
			t.Fatalf("got %q\nwant %q", got, want)
		}
	})
	t.Run("許可は何も書かない", func(t *testing.T) {
		if got := run(t, bash("git status"), agentEnv); got != "" {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("WS_ROLE が agent でなければ何も書かない", func(t *testing.T) {
		if got := run(t, bash("git switch main"), map[string]string{"WS_WORKTREE": wt}); got != "" {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("壊れた stdin は何も書かない", func(t *testing.T) {
		if got := run(t, "{not json", agentEnv); got != "" {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("WS_WORKTREE が空なら拒否", func(t *testing.T) {
		got := run(t, bash("git status"), map[string]string{"WS_ROLE": "agent"})
		if !strings.Contains(got, `"permissionDecision":"deny"`) || !strings.Contains(got, "tsumugi: 担当の worktree が分かりません。") {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("worktree 内の外向きシンボリックリンク越しの Write は拒否", func(t *testing.T) {
		outside, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outside, filepath.Join(wt, "link")); err != nil {
			t.Fatal(err)
		}
		in := `{"tool_name":"Write","tool_input":{"file_path":"` + wt + `/link/x.txt"},"cwd":"` + wt + `"}`
		if got := run(t, in, agentEnv); !strings.Contains(got, `"permissionDecision":"deny"`) {
			t.Fatalf("got %q", got)
		}
	})
}
