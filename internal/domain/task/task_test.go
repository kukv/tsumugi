package task_test

import (
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

func mustBranch(t *testing.T, s string) branch.Name {
	t.Helper()
	n, err := branch.NewName(s)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func newAgent(t *testing.T, name string) agent.Agent {
	t.Helper()
	n, err := agent.NewName(name)
	if err != nil {
		t.Fatal(err)
	}
	r, err := repo.NewPath("github.com/kukv/" + name)
	if err != nil {
		t.Fatal(err)
	}
	dir, _ := fspath.NewAbs("/ghq/" + name)
	return agent.New(agent.NewID(), n, r, dir, dir.Join("wt"), mustBranch(t, "feature/login"), mustBranch(t, "main"))
}

func newWorkspace(t *testing.T) workspace.Workspace {
	t.Helper()
	n, _ := workspace.NewName("work")
	dir, _ := fspath.NewAbs("/w/work")
	return workspace.Open(n, dir, nil)
}

func TestTaskCreateSolo(t *testing.T) {
	ws := newWorkspace(t)
	a := newAgent(t, "tsumugi")
	tk := task.CreateSolo(task.NewID(), ws, mustBranch(t, "feature/login"), a)
	if !tk.IsSolo() {
		t.Error("IsSolo = false")
	}
	if got := tk.Dir.String(); got != "/w/work/tasks/feature-login" {
		t.Errorf("Dir = %q", got)
	}
	if len(tk.Agents) != 1 || tk.Workspace != ws.Name {
		t.Errorf("Agents = %d, Workspace = %v", len(tk.Agents), tk.Workspace)
	}
}

func TestTaskReplaceAgent(t *testing.T) {
	a := newAgent(t, "tsumugi")
	tk := task.CreateSolo(task.NewID(), newWorkspace(t), mustBranch(t, "x"), a)

	if _, err := tk.ReplaceAgent(newAgent(t, "other")); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("知らない ID: err = %v, want ErrNotFound", err)
	}
	s, _ := agent.NewSessionID("sess")
	got, err := tk.ReplaceAgent(a.WithSession(s))
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := got.Agents[0].Session(); !ok {
		t.Error("置き換わっていない")
	}
	if _, ok := tk.Agents[0].Session(); ok {
		t.Error("元の Task の Agents が書き換わった")
	}
}

func TestTaskBlockers(t *testing.T) {
	a, b := newAgent(t, "a"), newAgent(t, "b")
	tk := task.CreateSolo(task.NewID(), newWorkspace(t), mustBranch(t, "x"), a)
	tk.Agents = append(tk.Agents, b)

	dirty := map[agent.ID]task.Dirtiness{b.ID: {Uncommitted: []string{"main.go"}}}
	blockers := tk.Blockers(dirty)
	if len(blockers) != 1 || blockers[0].Agent.ID != b.ID {
		t.Fatalf("Blockers = %+v", blockers)
	}
	if err := tk.RequireClosable(dirty); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("err = %v, want ErrConflict", err)
	}
	if err := tk.RequireClosable(map[agent.ID]task.Dirtiness{b.ID: {Unpushed: 1}}); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("未 push: err = %v, want ErrConflict", err)
	}
	if err := tk.RequireClosable(map[agent.ID]task.Dirtiness{}); err != nil {
		t.Errorf("全部 clean: err = %v, want nil", err)
	}
}
