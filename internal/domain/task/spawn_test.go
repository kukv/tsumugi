package task_test

import (
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func mustCheckout(t *testing.T, tk task.Task, ref string) task.Checkout {
	t.Helper()
	c, err := tk.FindCheckout(ref)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// addPlanned は計画どおりのエージェントを足したタスクを返す。
func addPlanned(t *testing.T, tk task.Task, p task.SpawnPlan) task.Task {
	t.Helper()
	a := agent.New(agent.NewID(), p.Name, p.Checkout.Repo, p.Checkout.RepoDir, p.Worktree, p.Branch, p.Checkout.Base)
	got, err := tk.AddAgent(a)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestPlanSpawn(t *testing.T) {
	tk := orchestratedTask(t, "github.com/kukv/br-cluster", "github.com/kukv/zitadel-tf")
	// ブランチ名はタスク名と別に渡す
	tk.Name = mustTaskName(t, "feature/login")
	br := mustBranch(t, "align-url")
	c := mustCheckout(t, tk, "br-cluster")
	p, err := tk.PlanSpawn(c, br)
	if err != nil {
		t.Fatal(err)
	}
	if p.NewWorktree || p.Name.String() != "br-cluster" || p.Branch != br || p.Worktree != c.Worktree || p.Checkout != c {
		t.Fatalf("1 体目: %+v", p)
	}

	tk = addPlanned(t, tk, p)
	p2, err := tk.PlanSpawn(mustCheckout(t, tk, fspathtest.Path("/ghq/github.com/kukv/br-cluster")), br)
	if err != nil {
		t.Fatal(err)
	}
	if !p2.NewWorktree || p2.Name.String() != "br-cluster-2" || p2.Branch.String() != "align-url-2" ||
		p2.Worktree != tk.Dir.Join("br-cluster-2") || p2.Checkout != c {
		t.Fatalf("2 体目: %+v", p2)
	}

	tk = addPlanned(t, tk, p2)
	p3, err := tk.PlanSpawn(c, br)
	if err != nil || p3.Name.String() != "br-cluster-3" || p3.Branch.String() != "align-url-3" {
		t.Fatalf("3 体目: %+v, %v", p3, err)
	}

	// 別のチェックアウトはまだ誰も使っていない
	z := mustCheckout(t, tk, "zitadel-tf")
	if pz, err := tk.PlanSpawn(z, br); err != nil || pz.NewWorktree || pz.Name.String() != "zitadel-tf" || pz.Worktree != z.Worktree {
		t.Fatalf("zitadel-tf: %+v, %v", pz, err)
	}
}

func TestPlanSpawnSkipsTakenNames(t *testing.T) {
	// br-cluster-2 という名前のリポがあれば、2 体目は br-cluster-3 にする
	tk := orchestratedTask(t, "github.com/kukv/br-cluster", "github.com/kukv/br-cluster-2")
	c := mustCheckout(t, tk, "br-cluster")
	p, err := tk.PlanSpawn(c, mustBranch(t, "feature/x"))
	if err != nil {
		t.Fatal(err)
	}
	tk = addPlanned(t, tk, p)
	p2, err := tk.PlanSpawn(c, mustBranch(t, "feature/x"))
	if err != nil || p2.Name.String() != "br-cluster-3" || p2.Branch.String() != "feature/x-3" || p2.Worktree != tk.Dir.Join("br-cluster-3") {
		t.Fatalf("2 体目: %+v, %v", p2, err)
	}
}

func TestPlanSpawnSkipsNamesIgnoringCase(t *testing.T) {
	// macOS のファイルシステムは大文字と小文字を区別しないので、Br-Cluster-2 があれば br-cluster-2 も使えない
	tk := orchestratedTask(t, "github.com/kukv/br-cluster", "github.com/kukv/Br-Cluster-2")
	c := mustCheckout(t, tk, "br-cluster")
	p, err := tk.PlanSpawn(c, mustBranch(t, "feature/x"))
	if err != nil {
		t.Fatal(err)
	}
	tk = addPlanned(t, tk, p)
	p2, err := tk.PlanSpawn(c, mustBranch(t, "feature/x"))
	if err != nil || p2.Name.String() != "br-cluster-3" {
		t.Fatalf("2 体目: %+v, %v", p2, err)
	}
}

func TestPlanSpawnRejects(t *testing.T) {
	tk := orchestratedTask(t, "github.com/kukv/br-cluster")
	c := mustCheckout(t, tk, "br-cluster")
	for range task.MaxAgents {
		p, err := tk.PlanSpawn(c, mustBranch(t, "feature/x"))
		if err != nil {
			t.Fatal(err)
		}
		tk = addPlanned(t, tk, p)
	}
	if _, err := tk.PlanSpawn(c, mustBranch(t, "feature/x")); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("6 体目: err = %v, want ErrConflict", err)
	}

	solo := task.CreateSolo(task.NewID(), newWorkspace(t), mustTaskName(t, "x"), newAgent(t, "tsumugi"))
	if _, err := solo.PlanSpawn(c, mustBranch(t, "feature/x")); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("ソロ: err = %v, want ErrConflict", err)
	}
}

func TestAddAgent(t *testing.T) {
	tk := orchestratedTask(t, "github.com/kukv/br-cluster")
	p, err := tk.PlanSpawn(mustCheckout(t, tk, "br-cluster"), mustBranch(t, "feature/x"))
	if err != nil {
		t.Fatal(err)
	}
	a := agent.New(agent.NewID(), p.Name, p.Checkout.Repo, p.Checkout.RepoDir, p.Worktree, p.Branch, p.Checkout.Base)
	got, err := tk.AddAgent(a)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Agents) != 1 || len(tk.Agents) != 0 {
		t.Fatalf("Agents: got %d, 元 %d", len(got.Agents), len(tk.Agents))
	}

	dup := agent.New(agent.NewID(), p.Name, p.Checkout.Repo, p.Checkout.RepoDir, p.Worktree, p.Branch, p.Checkout.Base)
	if _, err := got.AddAgent(dup); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("同じ名前: err = %v, want ErrConflict", err)
	}
	if _, err := got.AddAgent(newAgent(t, "orchestrator")); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("オーケストレーターと同じ名前: err = %v, want ErrConflict", err)
	}

	for _, n := range []string{"b", "c", "d", "e"} {
		if got, err = got.AddAgent(newAgent(t, n)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := got.AddAgent(newAgent(t, "f")); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("6 体目: err = %v, want ErrConflict", err)
	}
}
