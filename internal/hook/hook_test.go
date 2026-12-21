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

	t.Run("外を指す切れたリンクは指す先のパスになる", func(t *testing.T) {
		wt := filepath.Join(root, "wt-dangling")
		if err := os.MkdirAll(wt, 0o755); err != nil {
			t.Fatal(err)
		}
		target := filepath.Join(root, "outside2", "missing.txt")
		if err := os.Symlink(target, filepath.Join(wt, "dangling")); err != nil {
			t.Fatal(err)
		}
		if got := resolveRealPath(filepath.Join(wt, "dangling")); got != target {
			t.Fatalf("got %q, want %q", got, target)
		}
	})

	t.Run("相対の切れたリンクはリンクのある場所から解く", func(t *testing.T) {
		wt := filepath.Join(root, "wt-relative")
		if err := os.MkdirAll(filepath.Join(wt, "sub"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink("../new/x.txt", filepath.Join(wt, "sub", "link")); err != nil {
			t.Fatal(err)
		}
		if got, want := resolveRealPath(filepath.Join(wt, "sub", "link")), filepath.Join(wt, "new", "x.txt"); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run(".. はリンクを解いてからたどる", func(t *testing.T) {
		outside := filepath.Join(root, "far", "deep")
		if err := os.MkdirAll(outside, 0o755); err != nil {
			t.Fatal(err)
		}
		wt := filepath.Join(root, "wt-dotdot")
		if err := os.MkdirAll(wt, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outside, filepath.Join(wt, "link")); err != nil {
			t.Fatal(err)
		}
		// 字面では wt/x.txt だが、実際には far/x.txt
		if got, want := resolveRealPath(wt+"/link/../x.txt"), filepath.Join(root, "far", "x.txt"); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("リンクの輪でも止まる", func(t *testing.T) {
		dir := filepath.Join(root, "loop")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink("b", filepath.Join(dir, "a")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink("a", filepath.Join(dir, "b")); err != nil {
			t.Fatal(err)
		}
		_ = resolveRealPath(filepath.Join(dir, "a", "x"))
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
	write := func(path string) string {
		return `{"tool_name":"Write","tool_input":{"file_path":"` + path + `"},"cwd":"` + wt + `"}`
	}
	t.Run("外を指す切れたリンクへの Write は拒否", func(t *testing.T) {
		outside, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(outside, "missing.txt"), filepath.Join(wt, "dangling-out")); err != nil {
			t.Fatal(err)
		}
		if got := run(t, write(wt+"/dangling-out"), agentEnv); !strings.Contains(got, `"permissionDecision":"deny"`) {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("中を指す切れたリンクへの Write は許可", func(t *testing.T) {
		if err := os.Symlink(filepath.Join(wt, "new", "x.txt"), filepath.Join(wt, "dangling-in")); err != nil {
			t.Fatal(err)
		}
		if got := run(t, write(wt+"/dangling-in"), agentEnv); got != "" {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("パスの無い Edit は拒否", func(t *testing.T) {
		in := `{"tool_name":"Edit","tool_input":{},"cwd":"` + wt + `"}`
		got := run(t, in, agentEnv)
		if !strings.Contains(got, `"permissionDecision":"deny"`) || !strings.Contains(got, "tsumugi: 編集するファイルのパスが分かりません。") {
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

func TestRunDeniesSiblingWorktree(t *testing.T) {
	taskDir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	wt := filepath.Join(taskDir, "br-cluster")
	in := `{"tool_name":"Bash","tool_input":{"command":"cat ` + taskDir + `/zitadel-tf/main.tf"},"cwd":"` + wt + `"}`

	t.Run("WS_TASK_DIR があれば拒否", func(t *testing.T) {
		got := run(t, in, map[string]string{"WS_ROLE": "agent", "WS_WORKTREE": wt, "WS_TASK_DIR": taskDir})
		want := `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"tsumugi: 同じタスクのほかの worktree には触れません。"}}` + "\n"
		if got != want {
			t.Fatalf("got %q\nwant %q", got, want)
		}
	})
	t.Run("WS_TASK_DIR が壊れていれば拒否", func(t *testing.T) {
		got := run(t, in, map[string]string{"WS_ROLE": "agent", "WS_WORKTREE": wt, "WS_TASK_DIR": "relative/dir"})
		if !strings.Contains(got, `"permissionDecision":"deny"`) || !strings.Contains(got, "tsumugi: タスクのディレクトリが分かりません。") {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("WS_TASK_DIR が無ければ判定しない", func(t *testing.T) {
		if got := run(t, in, map[string]string{"WS_ROLE": "agent", "WS_WORKTREE": wt}); got != "" {
			t.Fatalf("got %q", got)
		}
	})
}
