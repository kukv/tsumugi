package filestore_test

import (
	"testing"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
	"github.com/kukv/tsumugi/internal/infra/filestore"
)

func abs(t *testing.T, raw string) fspath.Abs {
	t.Helper()
	a, err := fspath.NewAbs(raw)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func open(t *testing.T, dir fspath.Abs) *filestore.Store {
	t.Helper()
	s, warning, err := filestore.Open(dir, fspath.Abs{})
	if err != nil {
		t.Fatal(err)
	}
	if warning != "" {
		t.Fatalf("壊れていないのに警告が出た: %s", warning)
	}
	return s
}

func branchName(t *testing.T, raw string) branch.Name {
	t.Helper()
	b, err := branch.NewName(raw)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func taskName(t *testing.T, raw string) task.Name {
	t.Helper()
	n, err := task.NewName(raw)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func wsName(t *testing.T, raw string) workspace.Name {
	t.Helper()
	n, err := workspace.NewName(raw)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func newWorkspace(t *testing.T) workspace.Workspace {
	t.Helper()
	r, err := repo.NewPath("/ghq/github.com/kukv/tsumugi")
	if err != nil {
		t.Fatal(err)
	}
	return workspace.Open(wsName(t, "main"), abs(t, "/w/main"), []repo.Path{r})
}

// newTask はセッション ID を持つエージェント 1 体のタスクを返す。
func newTask(t *testing.T) task.Task {
	t.Helper()
	r, err := repo.NewPath("/ghq/github.com/kukv/tsumugi")
	if err != nil {
		t.Fatal(err)
	}
	name, err := agent.NewName("tsumugi")
	if err != nil {
		t.Fatal(err)
	}
	sid, err := agent.NewSessionID("sess-1")
	if err != nil {
		t.Fatal(err)
	}
	a := agent.New(agent.NewID(), name, r, abs(t, "/g/tsumugi"), abs(t, "/w/main/tasks/x-を直す/tsumugi"),
		branchName(t, "fix/x"), branchName(t, "main")).WithSession(sid)
	return task.CreateSolo(task.NewID(), newWorkspace(t), taskName(t, "x を直す"), a)
}
