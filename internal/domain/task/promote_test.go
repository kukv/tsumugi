package task_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// promoted はソロのタスクを、足すリポなしで昇格したタスクを返す。
func promoted(t *testing.T, solo task.Task) task.Task {
	t.Helper()
	got, err := solo.Promote(agent.NewOrchestrator(agent.NewID(), solo.Dir), nil)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestPromote(t *testing.T) {
	solo := soloTask(t, "github.com/kukv/structure")
	added := mustPlanAdded(t, solo, "github.com/kukv/br-cluster")
	o := agent.NewOrchestrator(agent.NewID(), solo.Dir)
	got, err := solo.Promote(o, added)
	if err != nil {
		t.Fatal(err)
	}
	if !got.IsOrchestrated() || got.Orchestrator.ID != o.ID || len(got.Agents) != 1 {
		t.Errorf("Mode = %q, Orchestrator = %v, Agents = %d", got.Mode, got.Orchestrator.ID, len(got.Agents))
	}
	if names := checkoutNames(got.Checkouts); !slices.Equal(names, []string{"structure", "br-cluster"}) {
		t.Errorf("Checkouts = %v", names)
	}
	if c, a := got.Checkouts[0], solo.Agents[0]; c.Worktree != a.Worktree || c.Base != a.Base || c.Repo != a.Repo || c.RepoDir != a.RepoDir {
		t.Errorf("ソロのエージェントのチェックアウト = %+v", c)
	}
	if !solo.IsSolo() || len(solo.Checkouts) != 0 {
		t.Errorf("元のタスクが変わった: %+v", solo)
	}
	if _, err := got.Promote(o, nil); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("2 回目の err = %v", err)
	}
}

func TestRequireSolo(t *testing.T) {
	solo := soloTask(t, "github.com/kukv/structure")
	if err := solo.RequireSolo(); err != nil {
		t.Errorf("ソロの err = %v", err)
	}
	if err := promoted(t, solo).RequireSolo(); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("昇格したタスクの err = %v", err)
	}
}

func TestPromotedTaskPlansSecondAgent(t *testing.T) {
	got := promoted(t, soloTask(t, "github.com/kukv/structure"))
	p, err := got.PlanSpawn(mustCheckout(t, got, "structure"), mustBranch(t, "feature/x"))
	if err != nil {
		t.Fatal(err)
	}
	if !p.NewWorktree || p.Name.String() != "structure-2" || p.Branch.String() != "feature/x-2" {
		t.Errorf("plan = %+v", p)
	}
}

func TestPromoteKeepsTitle(t *testing.T) {
	title, err := task.NewTitle("ログインの修正")
	if err != nil {
		t.Fatal(err)
	}
	solo := soloTask(t, "github.com/kukv/structure").Rename(title)
	if got := promoted(t, solo).DisplayName(); got != "ログインの修正" {
		t.Errorf("昇格したあとの DisplayName = %q", got)
	}
}
