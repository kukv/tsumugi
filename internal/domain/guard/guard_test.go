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
				d := guard.Decide(guard.Request{Tool: tool, Path: tt.path, Cwd: tt.cwd}, mustAbs(t, wt), identity)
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
	}
	for _, tt := range tests {
		t.Run(tt.command, func(t *testing.T) {
			d := guard.Decide(guard.Request{Tool: "Bash", Command: tt.command, Cwd: "/w"}, mustAbs(t, "/w"), identity)
			if d.Deny != tt.wantDeny {
				t.Fatalf("Deny = %v, want %v", d.Deny, tt.wantDeny)
			}
			if tt.wantDeny && d.Reason != "tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。" {
				t.Fatalf("Reason = %q", d.Reason)
			}
		})
	}
}

func TestDecideOtherTools(t *testing.T) {
	for _, tool := range []string{"Read", "Grep"} {
		d := guard.Decide(guard.Request{Tool: tool, Path: "/etc/passwd", Cwd: "/w"}, mustAbs(t, "/w"), identity)
		if d.Deny {
			t.Fatalf("%s: Deny = true", tool)
		}
	}
}
