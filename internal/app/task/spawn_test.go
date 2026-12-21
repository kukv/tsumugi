package task_test

import (
	"context"
	"errors"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// orchestratedTask は br-cluster と structure を選んで作ったタスク(エージェント 0 体)を返す。
func orchestratedTask(t *testing.T, e *env) task.Task {
	t.Helper()
	e.in.Repos = choices("github.com/kukv/br-cluster", "github.com/kukv/structure")
	return createdTask(t, e)
}

func spawn(t *testing.T, e *env, id task.ID, ref string) agent.Agent {
	t.Helper()
	a, err := e.svc.Spawn(context.Background(), id, ref)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestSpawnReusesCheckoutThenAddsWorktree(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	changed := app.TaskChanged{Task: tk.ID}

	// 1 回目: 誰も使っていないチェックアウトを使い、タスク名のブランチを作る
	a1 := spawn(t, e, tk.ID, "br-cluster")
	if !slices.Equal(e.git.Methods(), []string{"SwitchCreate"}) {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	if sw := e.git.Calls[0]; sw.Path.String() != "/ws/alpha/tasks/fix-login/br-cluster" || sw.Branch != tk.Name {
		t.Fatalf("SwitchCreate = %+v", sw)
	}
	if a1.Name.String() != "br-cluster" || !a1.Role.IsAgent() || a1.Worktree.String() != "/ws/alpha/tasks/fix-login/br-cluster" ||
		a1.Branch != tk.Name || a1.Base.String() != "main" || a1.RepoDir.String() != "/ghq/github.com/kukv/br-cluster" ||
		a1.Repo.String() != "github.com/kukv/br-cluster" {
		t.Fatalf("agent = %+v", a1)
	}
	if !slices.Equal(e.pub.Events(), []app.Event{changed}) {
		t.Fatalf("events = %v", e.pub.Events())
	}

	// 2 回目: フルパスでも引け、新しい worktree <タスク>/br-cluster-2 とブランチ <タスク名>-2 を作る
	e.git.Calls = nil
	a2 := spawn(t, e, tk.ID, "github.com/kukv/br-cluster")
	if !slices.Equal(e.git.Methods(), []string{"BranchExists", "AddDetachedWorktree", "SwitchCreate"}) {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	br2 := must(branch.NewName("fix-login-2"))
	if be := e.git.Calls[0]; be.RepoDir.String() != "/ghq/github.com/kukv/br-cluster" || be.Branch != br2 {
		t.Fatalf("BranchExists = %+v", be)
	}
	if add := e.git.Calls[1]; add.RepoDir.String() != "/ghq/github.com/kukv/br-cluster" ||
		add.Path.String() != "/ws/alpha/tasks/fix-login/br-cluster-2" || add.Branch.String() != "main" {
		t.Fatalf("AddDetachedWorktree = %+v", add)
	}
	if sw := e.git.Calls[2]; sw.Path.String() != "/ws/alpha/tasks/fix-login/br-cluster-2" || sw.Branch != br2 {
		t.Fatalf("SwitchCreate = %+v", sw)
	}
	if a2.Name.String() != "br-cluster-2" || a2.Branch != br2 || a2.ID == a1.ID {
		t.Fatalf("agent = %+v", a2)
	}
	if !slices.Equal(e.pub.Events(), []app.Event{changed, changed}) {
		t.Fatalf("events = %v", e.pub.Events())
	}
	saved := must(e.tasks.Find(context.Background(), tk.ID))
	if len(saved.Agents) != 2 || saved.Agents[0].ID != a1.ID || saved.Agents[1].ID != a2.ID {
		t.Fatalf("saved agents = %+v", saved.Agents)
	}
}

func TestSpawnBranchExists(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	spawn(t, e, tk.ID, "br-cluster")
	e.git.Calls = nil
	e.git.Existing[must(branch.NewName("fix-login-2"))] = true

	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster"); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if !slices.Equal(e.git.Methods(), []string{"BranchExists"}) {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	if saved := must(e.tasks.Find(context.Background(), tk.ID)); len(saved.Agents) != 1 || len(e.pub.Events()) != 1 {
		t.Fatalf("agents=%v events=%v", saved.Agents, e.pub.Events())
	}
}

func TestSpawnCleansUpNewWorktreeOnSaveFailure(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	boom := errors.New("update failed")

	// 使い回したチェックアウトは消さない
	e.tasks.UpdateErr = boom
	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster"); !errors.Is(err, boom) {
		t.Fatalf("1 回目: err = %v", err)
	}
	if slices.Contains(e.git.Methods(), "RemoveWorktree") || len(e.pub.Events()) != 0 {
		t.Fatalf("calls=%v events=%v", e.git.Methods(), e.pub.Events())
	}

	e.tasks.UpdateErr = nil
	spawn(t, e, tk.ID, "br-cluster")
	e.git.Calls = nil
	e.tasks.UpdateErr = boom
	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster"); !errors.Is(err, boom) {
		t.Fatalf("2 回目: err = %v", err)
	}
	// 新しく作った worktree だけを消す
	rm := e.git.Called("RemoveWorktree")
	if len(rm) != 1 || rm[0].Path.String() != "/ws/alpha/tasks/fix-login/br-cluster-2" ||
		rm[0].RepoDir.String() != "/ghq/github.com/kukv/br-cluster" || !rm[0].Force {
		t.Fatalf("RemoveWorktree = %+v", rm)
	}
	if !e.dirs.Present[abs("/ws/alpha/tasks/fix-login/br-cluster")] || len(e.pub.Events()) != 1 {
		t.Fatalf("present=%v events=%v", e.dirs.Present, e.pub.Events())
	}
}

func TestSpawnCleansUpNewWorktreeOnSwitchFailure(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	spawn(t, e, tk.ID, "br-cluster")
	e.git.Calls = nil
	boom := errors.New("switch failed")
	e.git.Errs["SwitchCreate"] = boom

	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster"); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	if rm := e.git.Called("RemoveWorktree"); len(rm) != 1 || rm[0].Path.String() != "/ws/alpha/tasks/fix-login/br-cluster-2" {
		t.Fatalf("RemoveWorktree = %+v", rm)
	}
	if saved := must(e.tasks.Find(context.Background(), tk.ID)); len(saved.Agents) != 1 {
		t.Fatalf("agents = %v", saved.Agents)
	}
}

func TestConcurrentSpawns(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	ctx := context.Background()

	// 1 つ目が worktree にブランチを作っている途中で 2 つ目を呼ぶ。直列でなければ、2 つ目は同じチェックアウトを選ぶ
	var switches atomic.Int32
	second := make(chan error, 1)
	e.git.Fail = func(c tasktest.Call) error {
		if c.Method == "SwitchCreate" && switches.Add(1) == 1 {
			go func() {
				_, err := e.svc.Spawn(ctx, tk.ID, "br-cluster")
				second <- err
			}()
			// 直列なら 2 つ目は待たされるので、ここで少し待ってから続ける
			time.Sleep(100 * time.Millisecond)
		}
		return nil
	}
	_, err := e.svc.Spawn(ctx, tk.ID, "br-cluster")
	if err := errors.Join(err, <-second); err != nil {
		t.Fatal(err)
	}
	// 同じチェックアウトや同じ -2 を選び合わず、負けた側の後始末で勝った側の worktree を消さない
	saved := must(e.tasks.Find(ctx, tk.ID))
	names := []string{}
	for _, a := range saved.Agents {
		names = append(names, a.Name.String())
	}
	if !slices.Equal(names, []string{"br-cluster", "br-cluster-2"}) {
		t.Fatalf("names = %v", names)
	}
	if rm := e.git.Called("RemoveWorktree"); len(rm) != 0 {
		t.Fatalf("RemoveWorktree = %+v", rm)
	}
	if len(e.pub.Events()) != 2 {
		t.Fatalf("events = %v", e.pub.Events())
	}
}
