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
	"github.com/kukv/tsumugi/internal/fspathtest"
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
	r, err := repo.NewPath(fspathtest.Path("/ghq/" + name))
	if err != nil {
		t.Fatal(err)
	}
	dir, _ := fspath.NewAbs(fspathtest.Path("/ghq/" + name))
	return agent.New(agent.NewID(), n, r, dir, dir.Join("wt"), mustBranch(t, "feature/login"), mustBranch(t, "main"))
}

func newWorkspace(t *testing.T) workspace.Workspace {
	t.Helper()
	n, _ := workspace.NewName("work")
	dir, _ := fspath.NewAbs(fspathtest.Path("/w/work"))
	return workspace.Open(n, dir, nil)
}

func TestTaskCreateSolo(t *testing.T) {
	ws := newWorkspace(t)
	a := newAgent(t, "tsumugi")
	tk := task.CreateSolo(task.NewID(), ws, mustTaskName(t, "feature/login"), a)
	if !tk.IsSolo() {
		t.Error("IsSolo = false")
	}
	if got := tk.Dir.String(); got != fspathtest.Path("/w/work/tasks/feature-login") {
		t.Errorf("Dir = %q", got)
	}
	if len(tk.Agents) != 1 || tk.Workspace != ws.Name {
		t.Errorf("Agents = %d, Workspace = %v", len(tk.Agents), tk.Workspace)
	}
}

func TestTaskReplaceAgent(t *testing.T) {
	a := newAgent(t, "tsumugi")
	tk := task.CreateSolo(task.NewID(), newWorkspace(t), mustTaskName(t, "x"), a)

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
	tk := task.CreateSolo(task.NewID(), newWorkspace(t), mustTaskName(t, "x"), a)
	tk.Agents = append(tk.Agents, b)

	dirty := map[fspath.Abs]task.Dirtiness{b.Worktree: {Uncommitted: []string{"main.go"}}}
	blockers := tk.Blockers(dirty)
	if len(blockers) != 1 || blockers[0].Name != b.Name || blockers[0].Worktree != b.Worktree {
		t.Fatalf("Blockers = %+v", blockers)
	}
	if err := tk.RequireClosable(dirty); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("err = %v, want ErrConflict", err)
	}
	if err := tk.RequireClosable(map[fspath.Abs]task.Dirtiness{b.Worktree: {Unpushed: 1}}); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("未 push: err = %v, want ErrConflict", err)
	}
	if err := tk.RequireClosable(map[fspath.Abs]task.Dirtiness{}); err != nil {
		t.Errorf("全部 clean: err = %v, want nil", err)
	}
}

func TestBlockersIncludeIdleCheckouts(t *testing.T) {
	tk := orchestratedTask(t, "github.com/kukv/br-cluster", "github.com/kukv/zitadel-tf")
	p, err := tk.PlanSpawn(mustCheckout(t, tk, "br-cluster"), mustBranch(t, "feature/x"))
	if err != nil {
		t.Fatal(err)
	}
	tk = addPlanned(t, tk, p)
	idle := mustCheckout(t, tk, "zitadel-tf")

	ws := tk.Worktrees()
	if len(ws) != 2 || ws[0].Name.String() != "br-cluster" || ws[0].Branch != mustBranch(t, "feature/x") ||
		ws[1].Name != idle.Name || ws[1].Dir != idle.Worktree || ws[1].RepoDir != idle.RepoDir || !ws[1].Branch.IsZero() {
		t.Fatalf("Worktrees = %+v", ws)
	}

	dirty := map[fspath.Abs]task.Dirtiness{
		idle.Worktree: {Uncommitted: []string{"main.tf"}},
		tk.Dir:        {Uncommitted: []string{"notes.md"}}, // オーケストレーターの場所は数えない
	}
	blockers := tk.Blockers(dirty)
	if len(blockers) != 1 || blockers[0].Name != idle.Name || blockers[0].Worktree != idle.Worktree {
		t.Fatalf("Blockers = %+v", blockers)
	}
	if err := tk.RequireClosable(dirty); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("err = %v, want ErrConflict", err)
	}
}

func TestParseModeAcceptsBoth(t *testing.T) {
	for _, raw := range []string{"solo", "orchestrated"} {
		if m, err := task.ParseMode(raw); err != nil || string(m) != raw {
			t.Errorf("ParseMode(%q) = %q, %v", raw, m, err)
		}
	}
	if _, err := task.ParseMode("team"); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("team: err = %v, want ErrValidation", err)
	}
}

func TestCreateOrchestrated(t *testing.T) {
	tk := orchestratedTask(t, "github.com/kukv/br-cluster")
	if !tk.IsOrchestrated() || tk.IsSolo() || len(tk.Agents) != 0 || len(tk.Checkouts) != 1 {
		t.Fatalf("task = %+v", tk)
	}
	if got := tk.Dir.String(); got != fspathtest.Path("/w/work/tasks/feature-x") {
		t.Errorf("Dir = %q", got)
	}
	p, err := tk.PlanSpawn(mustCheckout(t, tk, "br-cluster"), mustBranch(t, "feature/x"))
	if err != nil {
		t.Fatal(err)
	}
	tk = addPlanned(t, tk, p)
	m := tk.Members()
	if len(m) != 2 || m[0].ID != tk.Orchestrator.ID || m[1].ID != tk.Agents[0].ID {
		t.Fatalf("Members = %+v", m)
	}
}

func TestAgentFindsOrchestrator(t *testing.T) {
	tk := orchestratedTask(t, "github.com/kukv/br-cluster")
	o := tk.Orchestrator
	if got, err := tk.Agent(o.ID); err != nil || got.ID != o.ID {
		t.Fatalf("Agent(orchestrator) = %+v, %v", got, err)
	}
	s, _ := agent.NewSessionID("sess")
	got, err := tk.ReplaceAgent(o.WithSession(s))
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := got.Orchestrator.Session(); !ok {
		t.Error("オーケストレーターが置き換わっていない")
	}
	if _, ok := tk.Orchestrator.Session(); ok {
		t.Error("元の Task のオーケストレーターが書き換わった")
	}
}

func TestSoloHasNoOrchestrator(t *testing.T) {
	tk := task.CreateSolo(task.NewID(), newWorkspace(t), mustTaskName(t, "x"), newAgent(t, "tsumugi"))
	if m := tk.Members(); len(m) != 1 {
		t.Errorf("Members = %d, want 1", len(m))
	}
	if _, err := tk.Agent(agent.ID{}); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("ゼロの ID: err = %v, want ErrNotFound", err)
	}
	if _, err := tk.ReplaceAgent(agent.Agent{}); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("ゼロのエージェント: err = %v, want ErrNotFound", err)
	}
}
