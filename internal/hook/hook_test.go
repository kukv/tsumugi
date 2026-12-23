package hook

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain/fspath"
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
			t.Skipf("シンボリックリンクを作れない: %v", err)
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
			t.Skipf("シンボリックリンクを作れない: %v", err)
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
			t.Skipf("シンボリックリンクを作れない: %v", err)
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
			t.Skipf("シンボリックリンクを作れない: %v", err)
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
			t.Skipf("シンボリックリンクを作れない: %v", err)
		}
		if err := os.Symlink("a", filepath.Join(dir, "b")); err != nil {
			t.Skipf("シンボリックリンクを作れない: %v", err)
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

// jsonText は s を JSON の文字列の中身(前後の " を除く)にする。Windows のパスの \ を逃がす。
func jsonText(s string) string {
	b, err := json.Marshal(s)
	if err != nil {
		panic(err)
	}
	return string(b[1 : len(b)-1])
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
		return `{"tool_name":"Bash","tool_input":{"command":"` + jsonText(cmd) + `"},"cwd":"` + jsonText(wt) + `"}`
	}

	t.Run("拒否", func(t *testing.T) {
		got := run(t, bash("git switch main"), agentEnv)
		want := `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"}}` + "\n"
		if got != want {
			t.Fatalf("got %q\nwant %q", got, want)
		}
	})
	t.Run("PowerShell の道具は拒否", func(t *testing.T) {
		in := `{"tool_name":"PowerShell","tool_input":{"command":"Get-ChildItem"},"cwd":"` + jsonText(wt) + `"}`
		got := run(t, in, agentEnv)
		if !strings.Contains(got, `"permissionDecision":"deny"`) || !strings.Contains(got, "tsumugi: PowerShell の道具は使えません。Bash を使ってください。") {
			t.Fatalf("got %q", got)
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
		return `{"tool_name":"Write","tool_input":{"file_path":"` + jsonText(path) + `"},"cwd":"` + jsonText(wt) + `"}`
	}
	t.Run("外を指す切れたリンクへの Write は拒否", func(t *testing.T) {
		outside, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(outside, "missing.txt"), filepath.Join(wt, "dangling-out")); err != nil {
			t.Skipf("シンボリックリンクを作れない: %v", err)
		}
		if got := run(t, write(filepath.Join(wt, "dangling-out")), agentEnv); !strings.Contains(got, `"permissionDecision":"deny"`) {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("中を指す切れたリンクへの Write は許可", func(t *testing.T) {
		if err := os.Symlink(filepath.Join(wt, "new", "x.txt"), filepath.Join(wt, "dangling-in")); err != nil {
			t.Skipf("シンボリックリンクを作れない: %v", err)
		}
		if got := run(t, write(filepath.Join(wt, "dangling-in")), agentEnv); got != "" {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("パスの無い Edit は拒否", func(t *testing.T) {
		in := `{"tool_name":"Edit","tool_input":{},"cwd":"` + jsonText(wt) + `"}`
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
			t.Skipf("シンボリックリンクを作れない: %v", err)
		}
		in := `{"tool_name":"Write","tool_input":{"file_path":"` + jsonText(wt) + `/link/x.txt"},"cwd":"` + jsonText(wt) + `"}`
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
	in := `{"tool_name":"Bash","tool_input":{"command":"cat ` + jsonText(taskDir) + `/zitadel-tf/main.tf"},"cwd":"` + jsonText(wt) + `"}`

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

// gitT は利用者の git の設定に左右されずに git を流す。
func gitT(t *testing.T, dir string, args ...string) (string, error) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(),
		"GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_SYSTEM="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com",
		"GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.com",
	)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func mustGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	if out, err := gitT(t, dir, args...); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

// newDetachedWorktree は、ブランチの無い worktree を本物の git で作る。
func newDetachedWorktree(t *testing.T) fspath.Abs {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git がない")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	repo := filepath.Join(root, "repo")
	mustGit(t, root, "init", "-b", "main", repo)
	writeFile(t, filepath.Join(repo, "a.txt"), "base")
	mustGit(t, repo, "add", "a.txt")
	mustGit(t, repo, "commit", "-m", "base")
	wt, err := fspath.NewAbs(filepath.Join(root, "wt"))
	if err != nil {
		t.Fatal(err)
	}
	mustGit(t, repo, "worktree", "add", "--detach", wt.String())
	return wt
}

func TestDetached(t *testing.T) {
	check := func(t *testing.T, wt fspath.Abs, want bool) {
		t.Helper()
		if got := detached(wt); got != want {
			t.Fatalf("detached = %v, want %v", got, want)
		}
	}

	t.Run("ブランチを切ると false になる", func(t *testing.T) {
		wt := newDetachedWorktree(t)
		check(t, wt, true)
		mustGit(t, wt.String(), "switch", "-c", "x")
		check(t, wt, false)
	})
	t.Run("gitdir が相対パスでも worktree から解く", func(t *testing.T) {
		wt := newDetachedWorktree(t)
		writeFile(t, filepath.Join(wt.String(), ".git"), "gitdir: ../repo/.git/worktrees/wt\n")
		check(t, wt, true)
	})
	// am の途中も rebase-apply を置く
	for _, backend := range []string{"--merge", "--apply"} {
		t.Run("衝突で止まった rebase "+backend+" の途中は false", func(t *testing.T) {
			wt := newDetachedWorktree(t)
			dir := wt.String()
			for _, b := range []string{"x", "y"} {
				mustGit(t, dir, "switch", "-c", b, "main")
				writeFile(t, filepath.Join(dir, "a.txt"), b)
				mustGit(t, dir, "commit", "-am", b)
			}
			if out, err := gitT(t, dir, "rebase", backend, "x"); err == nil {
				t.Fatalf("衝突するはず: %s", out)
			}
			// HEAD がブランチを指していないことを確かめておく（そうでないと途中かを見ていない）
			if out, err := gitT(t, dir, "symbolic-ref", "HEAD"); err == nil {
				t.Fatalf("rebase の途中は detached のはず: %s", out)
			}
			check(t, wt, false)
		})
	}
	t.Run("bisect の途中は false", func(t *testing.T) {
		wt := newDetachedWorktree(t)
		mustGit(t, wt.String(), "bisect", "start")
		check(t, wt, false)
	})
	t.Run(".git が無ければ false", func(t *testing.T) {
		wt, err := fspath.NewAbs(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		check(t, wt, false)
	})
	t.Run("HEAD を読めなければ false", func(t *testing.T) {
		wt := newDetachedWorktree(t)
		writeFile(t, filepath.Join(wt.String(), ".git"), "gitdir: /nonexistent/tsumugi\n")
		check(t, wt, false)
	})
}

func TestRunDeniesEditWithoutBranch(t *testing.T) {
	wt := newDetachedWorktree(t)
	env := map[string]string{"WS_ROLE": "agent", "WS_WORKTREE": wt.String()}
	in := `{"tool_name":"Edit","tool_input":{"file_path":"` + jsonText(wt.String()) + `/a.txt"},"cwd":"` + jsonText(wt.String()) + `"}`

	want := `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"tsumugi: まだブランチがありません。変更の内容に合う名前を付けて ws_branch を呼び、ブランチを切ってからやり直してください。"}}` + "\n"
	if got := run(t, in, env); got != want {
		t.Fatalf("got %q\nwant %q", got, want)
	}
	mustGit(t, wt.String(), "switch", "-c", "x")
	if got := run(t, in, env); got != "" {
		t.Fatalf("ブランチを切ったあとは何も書かないはず: %q", got)
	}
}

func TestRunOrchestratorUnaffected(t *testing.T) {
	wt := newDetachedWorktree(t)
	in := `{"tool_name":"Edit","tool_input":{"file_path":"` + jsonText(wt.String()) + `/a.txt"},"cwd":"` + jsonText(wt.String()) + `"}`
	if got := run(t, in, map[string]string{"WS_ROLE": "orchestrator", "WS_WORKTREE": wt.String()}); got != "" {
		t.Fatalf("got %q", got)
	}
}
