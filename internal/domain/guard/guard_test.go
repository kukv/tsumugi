package guard_test

import (
	"testing"

	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/guard"
)

func identity(p string) string { return p }

func mustAbs(t *testing.T, raw string) fspath.Abs {
	t.Helper()
	a, err := fspath.NewAbs(raw)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestDecideEditPaths(t *testing.T) {
	const wt = "/w/task/repo"
	tests := []struct {
		name     string
		path     string
		cwd      string
		wantDeny bool
	}{
		{"worktree 内", wt + "/a/b.go", wt, false},
		{"相対パスは Cwd 基準", "x.go", wt, false},
		{"../ で外へ出る", "../other/x.go", wt, true},
		{"前方一致の罠", wt + "-2/x.go", wt, true},
		{"worktree 自身", wt, wt, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, tool := range []string{"Edit", "Write", "MultiEdit", "NotebookEdit"} {
				d := guard.Decide(guard.Request{Tool: tool, Path: tt.path, Cwd: tt.cwd}, mustAbs(t, wt), fspath.Abs{}, identity)
				if d.Deny != tt.wantDeny {
					t.Fatalf("%s: Deny = %v, want %v", tool, d.Deny, tt.wantDeny)
				}
				if tt.wantDeny && d.Reason != "tsumugi: 担当の worktree（"+wt+"）の外のファイルは編集できません。" {
					t.Fatalf("Reason = %q", d.Reason)
				}
			}
		})
	}
}

func TestDecideBash(t *testing.T) {
	tests := []struct {
		command  string
		wantDeny bool
	}{
		{"git worktree add ../x", true},
		{"git switch main", true},
		{"git -C . checkout main", true},
		{"cd x && git checkout -b y", true},
		{"git status", false},
		{"git checkout -- a.go", false},
		{"git commit -m 'switch to x'", false},
		{"echo git switch", false},
		{"git push", false},
		{"git checkout main --", true},
		{"(git switch x)", true},
		{"true & git checkout y", true},
		{"echo $(git switch z)", true},
		{"echo `git switch z`", true},
		{"{ git switch z; }", true},
		{"FOO=1 git switch a", true},
		{"/usr/bin/git switch a", true},
		{"env git switch a", true},
		{"sudo git switch a", true},
		{"nohup git switch a", true},
		{"git --work-tree . switch a", true},
		{"git --git-dir .git checkout main", true},
		{"git --git-dir=.git switch a", true},
		{"git checkout main -- a.go", false},
		{"git -C sub status", false},
		{"FOO=1 git status", false},
		{"cd x && git log --oneline", false},
	}
	for _, tt := range tests {
		t.Run(tt.command, func(t *testing.T) {
			d := guard.Decide(guard.Request{Tool: "Bash", Command: tt.command, Cwd: "/w"}, mustAbs(t, "/w"), fspath.Abs{}, identity)
			if d.Deny != tt.wantDeny {
				t.Fatalf("Deny = %v, want %v", d.Deny, tt.wantDeny)
			}
			if tt.wantDeny && d.Reason != "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。" {
				t.Fatalf("Reason = %q", d.Reason)
			}
		})
	}
}

func TestDecideEditEmptyPath(t *testing.T) {
	for _, tool := range []string{"Edit", "Write", "MultiEdit", "NotebookEdit"} {
		d := guard.Decide(guard.Request{Tool: tool, Path: "", Cwd: "/w"}, mustAbs(t, "/w"), fspath.Abs{}, identity)
		if !d.Deny || d.Reason != "tsumugi: 編集するファイルのパスが分かりません。" {
			t.Fatalf("%s: パスが空なら拒否するはず: %+v", tool, d)
		}
	}
}

func TestDecideOtherTools(t *testing.T) {
	for _, tool := range []string{"Read", "Grep"} {
		d := guard.Decide(guard.Request{Tool: tool, Path: "/etc/passwd", Cwd: "/w"}, mustAbs(t, "/w"), fspath.Abs{}, identity)
		if d.Deny {
			t.Fatalf("%s: Deny = true", tool)
		}
	}
}

func TestDecideSiblingWorktree(t *testing.T) {
	const taskDir = "/ws/a/tasks/x"
	const wt = taskDir + "/br-cluster"
	const reason = "tsumugi: 同じタスクのほかの worktree には触れません。"
	tests := []struct {
		name     string
		command  string
		wantDeny bool
	}{
		{"ほかの worktree", "cat " + taskDir + "/zitadel-tf/main.tf", true},
		{"自分の worktree", "cat " + wt + "/a.go", false},
		{"前方一致で取り違えない", "ls " + taskDir + "/br-cluster-2", true},
		{"自分の worktree そのもの", "ls " + wt + " && git status", false},
		{"自分とほかの両方", "cat " + wt + "/a.go " + taskDir + "/zitadel-tf/main.tf", true},
		{"引用符の中", `cat "` + taskDir + `/zitadel-tf/main.tf"`, true},
		{"オプションの値", "git diff --no-index a.go --output=" + taskDir + "/zitadel-tf/x", true},
		{"自分の worktree から .. で出る", "cat " + wt + "/../zitadel-tf/main.tf", true},
		{"タスクのディレクトリそのもの", "ls " + taskDir + "/", false},
		{"タスクの外", "cat /ws/a/tasks/x-2/zitadel-tf/main.tf", false},
		{"自分の worktree の後ろに :", "docker run -v " + wt + ":/app img", false},
		{"自分の worktree の後ろに ,", "docker run --mount type=bind,source=" + wt + ",target=/app img", false},
		{"自分の worktree の後ろに =", "tool --map " + wt + "=/app", false},
		{"ほかの worktree の後ろに :", "docker run -v " + taskDir + "/zitadel-tf:/app img", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			d := guard.Decide(guard.Request{Tool: "Bash", Command: tt.command, Cwd: wt}, mustAbs(t, wt), mustAbs(t, taskDir), identity)
			if d.Deny != tt.wantDeny {
				t.Fatalf("Deny = %v, want %v", d.Deny, tt.wantDeny)
			}
			if tt.wantDeny && d.Reason != reason {
				t.Fatalf("Reason = %q", d.Reason)
			}
		})
	}

	t.Run("taskDir に空白があっても見る", func(t *testing.T) {
		const spaced = "/ws/My Project/tasks/x"
		own := mustAbs(t, spaced+"/br-cluster")
		for cmd, wantDeny := range map[string]bool{
			`cat "` + spaced + `/zitadel-tf/main.tf"`: true,
			`cat "` + spaced + `/br-cluster/a.go"`:    false,
		} {
			d := guard.Decide(guard.Request{Tool: "Bash", Command: cmd, Cwd: own.String()}, own, mustAbs(t, spaced), identity)
			if d.Deny != wantDeny || (wantDeny && d.Reason != reason) {
				t.Errorf("%s: got %+v, want Deny = %v", cmd, d, wantDeny)
			}
		}
	})
	t.Run("taskDir がゼロ値なら判定しない", func(t *testing.T) {
		d := guard.Decide(guard.Request{Tool: "Bash", Command: "cat " + taskDir + "/zitadel-tf/main.tf", Cwd: wt}, mustAbs(t, wt), fspath.Abs{}, identity)
		if d.Deny {
			t.Fatalf("Deny = true: %+v", d)
		}
	})
	t.Run("ブランチの切り替えは前と同じ理由で拒否", func(t *testing.T) {
		d := guard.Decide(guard.Request{Tool: "Bash", Command: "git switch main", Cwd: wt}, mustAbs(t, wt), mustAbs(t, taskDir), identity)
		if !d.Deny || d.Reason != "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。" {
			t.Fatalf("got %+v", d)
		}
	})
}
