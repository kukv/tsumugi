package task_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

func taskIn(t *testing.T, wsName, branchName string) task.Task {
	t.Helper()
	ws, err := workspace.NewName(wsName)
	if err != nil {
		t.Fatal(err)
	}
	tk := task.CreateSolo(task.NewID(), newWorkspace(t), mustBranch(t, branchName), newAgent(t, "tsumugi"))
	tk.Workspace = ws
	return tk
}

func TestRequireNoTasksInConflict(t *testing.T) {
	home, err := workspace.NewName("home-lab")
	if err != nil {
		t.Fatal(err)
	}
	err = task.RequireNoTasksIn(home, []task.Task{
		taskIn(t, "home-lab", "fix-a"), taskIn(t, "home-lab", "fix-b"), taskIn(t, "other", "fix-c"),
	})
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want ErrConflict", err)
	}
	msg := err.Error()
	if !strings.Contains(msg, "fix-a") || !strings.Contains(msg, "fix-b") || strings.Contains(msg, "fix-c") {
		t.Fatalf("message = %q", msg)
	}
}

func TestRequireNoTasksInEmpty(t *testing.T) {
	home, err := workspace.NewName("home-lab")
	if err != nil {
		t.Fatal(err)
	}
	if err := task.RequireNoTasksIn(home, []task.Task{taskIn(t, "other", "fix-c")}); err != nil {
		t.Fatal(err)
	}
}
