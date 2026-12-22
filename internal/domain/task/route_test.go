package task_test

import (
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
)

func mustName(t *testing.T, raw string) agent.Name {
	t.Helper()
	n, err := agent.NewName(raw)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// teamTask は br-cluster と zitadel-tf のエージェントがいるタスクを返す。
func teamTask(t *testing.T) (tk task.Task, br, zt agent.Agent) {
	t.Helper()
	tk = orchestratedTask(t, "github.com/kukv/br-cluster", "github.com/kukv/zitadel-tf")
	for _, ref := range []string{"br-cluster", "zitadel-tf"} {
		p, err := tk.PlanSpawn(mustCheckout(t, tk, ref), mustBranch(t, "feature/x"))
		if err != nil {
			t.Fatal(err)
		}
		tk = addPlanned(t, tk, p)
	}
	return tk, tk.Agents[0], tk.Agents[1]
}

func TestRecipient(t *testing.T) {
	tk, br, _ := teamTask(t)
	o := tk.Orchestrator

	if got, err := tk.Recipient(o.ID, mustName(t, "br-cluster")); err != nil || got.ID != br.ID {
		t.Errorf("オーケストレーター → br-cluster: %s, %v", got.Name, err)
	}
	if got, err := tk.Recipient(br.ID, mustName(t, "orchestrator")); err != nil || got.ID != o.ID {
		t.Errorf("br-cluster → orchestrator: %s, %v", got.Name, err)
	}
	if _, err := tk.Recipient(br.ID, mustName(t, "zitadel-tf")); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("エージェント同士: err = %v, want ErrValidation", err)
	}
	if _, err := tk.Recipient(o.ID, mustName(t, "nobody")); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("知らない名前: err = %v, want ErrNotFound", err)
	}
	if _, err := tk.Recipient(o.ID, mustName(t, "orchestrator")); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("自分宛て: err = %v, want ErrValidation", err)
	}
	if _, err := tk.Recipient(agent.NewID(), mustName(t, "orchestrator")); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("知らない送り手: err = %v, want ErrNotFound", err)
	}

	a := newAgent(t, "tsumugi")
	solo := task.CreateSolo(task.NewID(), newWorkspace(t), mustTaskName(t, "x"), a)
	if _, err := solo.Recipient(a.ID, mustName(t, "orchestrator")); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("ソロ: err = %v, want ErrConflict", err)
	}
}

func TestRequireOrchestrator(t *testing.T) {
	tk, br, _ := teamTask(t)
	if err := tk.RequireOrchestrator(tk.Orchestrator.ID); err != nil {
		t.Errorf("オーケストレーター: err = %v", err)
	}
	if err := tk.RequireOrchestrator(br.ID); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("エージェント: err = %v, want ErrConflict", err)
	}
	solo := task.CreateSolo(task.NewID(), newWorkspace(t), mustTaskName(t, "x"), newAgent(t, "tsumugi"))
	if err := solo.RequireOrchestrator(agent.ID{}); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("ソロでゼロの ID: err = %v, want ErrConflict", err)
	}
}

func TestUserCopyTo(t *testing.T) {
	tk, br, _ := teamTask(t)
	if o, ok := tk.UserCopyTo(br.ID); !ok || o.ID != tk.Orchestrator.ID {
		t.Errorf("エージェント: %s, %v", o.Name, ok)
	}
	if _, ok := tk.UserCopyTo(tk.Orchestrator.ID); ok {
		t.Error("オーケストレーター自身: ok = true")
	}
	a := newAgent(t, "tsumugi")
	solo := task.CreateSolo(task.NewID(), newWorkspace(t), mustTaskName(t, "x"), a)
	if _, ok := solo.UserCopyTo(a.ID); ok {
		t.Error("ソロ: ok = true")
	}
}
