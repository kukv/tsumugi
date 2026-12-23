package task_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

// orchestratedTask は br-cluster と structure を選んで作ったタスク(エージェント 0 体)を返す。
func orchestratedTask(t *testing.T, e *env) task.Task {
	t.Helper()
	e.in.Repos = choices("/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure")
	return createdTask(t, e)
}

func spawn(t *testing.T, e *env, id task.ID, ref string) agent.Agent {
	t.Helper()
	// 最初の 1 体で決めるブランチ名。2 体目からも同じ名前を渡せる
	a, err := e.svc.Spawn(context.Background(), id, ref, fixLogin)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestSpawnFindsCheckoutByAbsolutePath(t *testing.T) {
	e := newEnv(t)
	e.in.Repos = choices("/src/api", "/work/web")
	tk := createdTask(t, e)

	a := spawn(t, e, tk.ID, fspathtest.Path("/work/web"))
	if a.RepoDir != abs("/work/web") || a.Worktree != tk.Dir.Join("web") {
		t.Fatalf("agent = %+v", a)
	}
}

func TestSpawnReusesCheckoutThenAddsWorktree(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	changed := app.TaskChanged{Task: tk.ID}

	// 1 回目: 誰も使っていないチェックアウトを使い、渡した名前のブランチを作る
	a1 := spawn(t, e, tk.ID, "br-cluster")
	// 名前を決める 1 回目は、全部のリポに同じ名前のブランチが無いことを確かめる
	if !slices.Equal(e.git.Methods(), []string{"BranchExists", "BranchExists", "SwitchCreate"}) {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	if sw := e.git.Calls[2]; sw.Path.String() != fspathtest.Path("/ws/alpha/tasks/fix-login/br-cluster") || sw.Branch != fixLogin {
		t.Fatalf("SwitchCreate = %+v", sw)
	}
	if a1.Name.String() != "br-cluster" || !a1.Role.IsAgent() || a1.Worktree.String() != fspathtest.Path("/ws/alpha/tasks/fix-login/br-cluster") ||
		a1.Branch != fixLogin || a1.Base.String() != "main" || a1.RepoDir.String() != fspathtest.Path("/ghq/github.com/kukv/br-cluster") ||
		a1.Repo.String() != fspathtest.Path("/ghq/github.com/kukv/br-cluster") {
		t.Fatalf("agent = %+v", a1)
	}
	if !slices.Equal(e.pub.Events(), []app.Event{changed}) {
		t.Fatalf("events = %v", e.pub.Events())
	}

	// 2 回目: フルパスでも引け、新しい worktree <タスク>/br-cluster-2 とブランチ <タスク名>-2 を作る
	e.git.Calls = nil
	a2 := spawn(t, e, tk.ID, fspathtest.Path("/ghq/github.com/kukv/br-cluster"))
	if !slices.Equal(e.git.Methods(), []string{"BranchExists", "AddDetachedWorktree", "SwitchCreate"}) {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	br2 := must(branch.NewName("fix-login-2"))
	if be := e.git.Calls[0]; be.RepoDir.String() != fspathtest.Path("/ghq/github.com/kukv/br-cluster") || be.Branch != br2 {
		t.Fatalf("BranchExists = %+v", be)
	}
	if add := e.git.Calls[1]; add.RepoDir.String() != fspathtest.Path("/ghq/github.com/kukv/br-cluster") ||
		add.Path.String() != fspathtest.Path("/ws/alpha/tasks/fix-login/br-cluster-2") || add.Branch.String() != "main" {
		t.Fatalf("AddDetachedWorktree = %+v", add)
	}
	if sw := e.git.Calls[2]; sw.Path.String() != fspathtest.Path("/ws/alpha/tasks/fix-login/br-cluster-2") || sw.Branch != br2 {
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
	e.git.Branches[tasktest.Ref{RepoDir: abs("/ghq/github.com/kukv/br-cluster"), Branch: must(branch.NewName("fix-login-2"))}] = true

	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster", fixLogin); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if !slices.Equal(e.git.Methods(), []string{"BranchExists"}) {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	if saved := must(e.tasks.Find(context.Background(), tk.ID)); len(saved.Agents) != 1 || len(e.pub.Events()) != 1 {
		t.Fatalf("agents=%v events=%v", saved.Agents, e.pub.Events())
	}
}

func TestSpawnRollsBackReusedCheckoutOnSaveFailure(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	repoDir := abs("/ghq/github.com/kukv/br-cluster")
	checkout := abs("/ws/alpha/tasks/fix-login/br-cluster")
	e.tasks.UpdateErr = errors.New("update failed")

	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster", fixLogin); !errors.Is(err, e.tasks.UpdateErr) {
		t.Fatalf("err = %v", err)
	}
	// チェックアウトは消さず、origin/<base> の detached に戻してから、作ったブランチを消す
	want := []string{"BranchExists", "BranchExists", "SwitchCreate", "Detach", "DeleteBranchIfMerged"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if d := e.git.Calls[3]; d.Path != checkout || d.Branch.String() != "main" {
		t.Fatalf("Detach = %+v", d)
	}
	if del := e.git.Calls[4]; del.RepoDir != repoDir || del.Branch != fixLogin {
		t.Fatalf("DeleteBranchIfMerged = %+v", del)
	}
	if e.git.HasBranch(repoDir, fixLogin) || !e.dirs.Present[checkout] || len(e.pub.Events()) != 0 {
		t.Fatalf("branch=%v present=%v events=%v", e.git.HasBranch(repoDir, fixLogin), e.dirs.Present[checkout], e.pub.Events())
	}

	// 元の形に戻ったので、やり直せば同じチェックアウトを使える
	e.tasks.UpdateErr = nil
	if a := spawn(t, e, tk.ID, "br-cluster"); a.Worktree != checkout || a.Branch != fixLogin {
		t.Fatalf("agent = %+v", a)
	}
}

func TestSpawnCleansUpNewWorktreeOnSaveFailure(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	spawn(t, e, tk.ID, "br-cluster")
	e.git.Calls = nil
	repoDir := abs("/ghq/github.com/kukv/br-cluster")
	br2 := must(branch.NewName("fix-login-2"))
	e.tasks.UpdateErr = errors.New("update failed")

	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster", fixLogin); !errors.Is(err, e.tasks.UpdateErr) {
		t.Fatalf("err = %v", err)
	}
	// 新しく作った worktree とブランチだけを消す(使い回したチェックアウトには触れない)
	want := []string{"BranchExists", "AddDetachedWorktree", "SwitchCreate", "RemoveWorktree", "DeleteBranchIfMerged"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if rm := e.git.Calls[3]; rm.Path.String() != fspathtest.Path("/ws/alpha/tasks/fix-login/br-cluster-2") || rm.RepoDir != repoDir || !rm.Force {
		t.Fatalf("RemoveWorktree = %+v", rm)
	}
	if del := e.git.Calls[4]; del.RepoDir != repoDir || del.Branch != br2 {
		t.Fatalf("DeleteBranchIfMerged = %+v", del)
	}
	if e.git.HasBranch(repoDir, br2) || !e.git.HasBranch(repoDir, fixLogin) || !e.dirs.Present[abs("/ws/alpha/tasks/fix-login/br-cluster")] {
		t.Fatalf("branches=%v present=%v", e.git.Branches, e.dirs.Present)
	}
	if len(e.pub.Events()) != 1 {
		t.Fatalf("events = %v", e.pub.Events())
	}

	// <タスク名>-2 の枠が空いたので、やり直せば同じ名前で作れる
	e.tasks.UpdateErr = nil
	if a := spawn(t, e, tk.ID, "br-cluster"); a.Name.String() != "br-cluster-2" || a.Branch != br2 {
		t.Fatalf("agent = %+v", a)
	}
}

func TestSpawnCleansUpNewWorktreeOnSwitchFailure(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	spawn(t, e, tk.ID, "br-cluster")
	e.git.Calls = nil
	boom := errors.New("switch failed")
	e.git.Errs["SwitchCreate"] = boom

	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster", fixLogin); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	// ブランチはできていないので、worktree だけを消す
	want := []string{"BranchExists", "AddDetachedWorktree", "SwitchCreate", "RemoveWorktree"}
	if !slices.Equal(e.git.Methods(), want) || e.git.Calls[3].Path.String() != fspathtest.Path("/ws/alpha/tasks/fix-login/br-cluster-2") {
		t.Fatalf("calls = %+v", e.git.Calls)
	}
	if saved := must(e.tasks.Find(context.Background(), tk.ID)); len(saved.Agents) != 1 {
		t.Fatalf("agents = %v", saved.Agents)
	}
}

func TestSpawnReusedCheckoutSwitchFailureTouchesNothing(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	boom := errors.New("switch failed")
	e.git.Errs["SwitchCreate"] = boom

	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster", fixLogin); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	// 何も作れていないので、チェックアウトもブランチも触らない
	if !slices.Equal(e.git.Methods(), []string{"BranchExists", "BranchExists", "SwitchCreate"}) || !e.dirs.Present[abs("/ws/alpha/tasks/fix-login/br-cluster")] {
		t.Fatalf("calls=%v present=%v", e.git.Methods(), e.dirs.Present)
	}
}

func TestCloseWaitsForInFlightSpawn(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	ctx := context.Background()

	// Spawn が worktree にブランチを作っている途中で Close を呼ぶ。直列でなければ、増えたエージェントを Retire しないまま閉じる
	var switches atomic.Int32
	closed := make(chan error, 1)
	e.git.Fail = func(c tasktest.Call) error {
		if c.Method == "SwitchCreate" && switches.Add(1) == 1 {
			go func() { closed <- e.svc.Close(ctx, tk.ID) }()
			// 直列なら Close は待たされるので、ここで少し待ってから続ける
			time.Sleep(100 * time.Millisecond)
		}
		return nil
	}
	a, err := e.svc.Spawn(ctx, tk.ID, "br-cluster", fixLogin)
	if err != nil {
		t.Fatalf("spawn: %v", err)
	}
	if err := <-closed; err != nil {
		t.Fatalf("close: %v", err)
	}
	if !slices.Equal(e.stopper.Retired, []agent.ID{tk.Orchestrator.ID, a.ID}) {
		t.Fatalf("retired = %v", e.stopper.Retired)
	}
	if !slices.Equal(e.timeline.Deleted, []agent.ID{tk.Orchestrator.ID, a.ID}) || len(e.tasks.Items) != 0 {
		t.Fatalf("timeline=%v tasks=%v", e.timeline.Deleted, e.tasks.Items)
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
				_, err := e.svc.Spawn(ctx, tk.ID, "br-cluster", fixLogin)
				second <- err
			}()
			// 直列なら 2 つ目は待たされるので、ここで少し待ってから続ける
			time.Sleep(100 * time.Millisecond)
		}
		return nil
	}
	_, err := e.svc.Spawn(ctx, tk.ID, "br-cluster", fixLogin)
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

func taskBranch(t *testing.T, e *env, id task.ID) branch.Name {
	t.Helper()
	return must(e.tasks.Find(context.Background(), id)).Branch
}

func TestSpawnDecidesBranch(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	br := must(branch.NewName("align-url"))

	a1 := must(e.svc.Spawn(context.Background(), tk.ID, "br-cluster", br))
	if a1.Branch != br || taskBranch(t, e, tk.ID) != br {
		t.Fatalf("agent=%q task=%q", a1.Branch, taskBranch(t, e, tk.ID))
	}
	// 決まったあとは省いても同じ名前になる
	a2 := must(e.svc.Spawn(context.Background(), tk.ID, "structure", branch.Name{}))
	if a2.Branch != br {
		t.Fatalf("agent = %+v", a2)
	}
}

func TestSpawnWithoutBranchTouchesNothing(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	switches, adds := len(e.git.Called("SwitchCreate")), len(e.git.Called("AddDetachedWorktree"))

	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster", branch.Name{}); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("err = %v", err)
	}
	if len(e.git.Called("SwitchCreate")) != switches || len(e.git.Called("AddDetachedWorktree")) != adds {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	saved := must(e.tasks.Find(context.Background(), tk.ID))
	if !saved.Branch.IsZero() || len(saved.Agents) != 0 || len(e.pub.Events()) != 0 {
		t.Fatalf("task=%+v events=%v", saved, e.pub.Events())
	}
}

func TestSpawnChecksEveryRepoWhenDeciding(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	br := must(branch.NewName("align-url"))
	e.git.Branches = map[tasktest.Ref]bool{{RepoDir: abs("/ghq/github.com/kukv/structure"), Branch: br}: true}

	_, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster", br)
	want := "同じ名前のブランチが " + fspathtest.Path("/ghq/github.com/kukv/structure") + " にすでにあります: align-url。別の名前で呼び直してください"
	if !errors.Is(err, domain.ErrConflict) || !strings.HasSuffix(err.Error(), want) {
		t.Fatalf("err = %v", err)
	}
	if len(e.git.Called("SwitchCreate")) != 0 || !taskBranch(t, e, tk.ID).IsZero() {
		t.Fatalf("calls=%v branch=%q", e.git.Methods(), taskBranch(t, e, tk.ID))
	}
}

func TestSpawnFailureLeavesBranchUndecided(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	e.tasks.UpdateErr = errors.New("update failed")
	if _, err := e.svc.Spawn(context.Background(), tk.ID, "br-cluster", must(branch.NewName("align-url"))); !errors.Is(err, e.tasks.UpdateErr) {
		t.Fatalf("err = %v", err)
	}
	if got := taskBranch(t, e, tk.ID); !got.IsZero() {
		t.Fatalf("branch = %q", got)
	}

	e.tasks.UpdateErr = nil
	br := must(branch.NewName("other"))
	if a := must(e.svc.Spawn(context.Background(), tk.ID, "br-cluster", br)); a.Branch != br || taskBranch(t, e, tk.ID) != br {
		t.Fatalf("agent = %+v", a)
	}
}
