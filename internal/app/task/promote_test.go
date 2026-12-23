package task_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// soloWorktree は newEnv の既定(tsumugi を 1 つ選ぶ)で作ったソロのエージェントの worktree。
const soloWorktree = "/ws/alpha/tasks/fix-login/tsumugi"

func promoteInput(id task.ID, repos ...string) apptask.PromoteInput {
	return apptask.PromoteInput{Task: id, Repos: choices(repos...)}
}

func checkoutNames(cs []task.Checkout) []string {
	out := make([]string, 0, len(cs))
	for _, c := range cs {
		out = append(out, c.Name.String())
	}
	return out
}

// withoutGhq は e のサービスを、ghq が見つからなかったときのものに差し替える。
func withoutGhq(e *env) {
	e.deps.GhqRoot = fspath.Abs{}
	e.svc = apptask.NewService(e.deps)
}

// requireStillSolo はタスクがソロのまま保存され、イベントが出ていないことを確かめる。
func requireStillSolo(t *testing.T, e *env, id task.ID) {
	t.Helper()
	saved := must(e.tasks.Find(context.Background(), id))
	if !saved.IsSolo() || len(saved.Checkouts) != 0 || len(e.pub.Events()) != 0 {
		t.Fatalf("saved = %+v, events = %v", saved, e.pub.Events())
	}
}

func TestPromote(t *testing.T) {
	e := newEnv(t)
	tk := branchedTask(t, e)

	got, err := e.svc.Promote(context.Background(), promoteInput(tk.ID, "/ghq/github.com/kukv/br-cluster"))
	if err != nil {
		t.Fatal(err)
	}
	if !got.IsOrchestrated() || got.Orchestrator.Worktree != tk.Dir || !got.Orchestrator.Role.IsOrchestrator() {
		t.Fatalf("got = %+v", got)
	}
	if names := checkoutNames(got.Checkouts); !slices.Equal(names, []string{"tsumugi", "br-cluster"}) {
		t.Fatalf("checkouts = %v", names)
	}
	// ソロのエージェントはそのまま配下に入る
	if len(got.Agents) != 1 || got.Agents[0].ID != tk.Agents[0].ID {
		t.Fatalf("agents = %+v", got.Agents)
	}
	saved := must(e.tasks.Find(context.Background(), tk.ID))
	if !saved.IsOrchestrated() || saved.Orchestrator.ID != got.Orchestrator.ID || len(saved.Checkouts) != 2 {
		t.Fatalf("saved = %+v", saved)
	}
	if !slices.Equal(e.pub.Events(), []app.Event{app.TaskChanged{Task: tk.ID}}) {
		t.Fatalf("events = %v", e.pub.Events())
	}

	// 足すリポだけを検査し、detached の worktree を作る。ソロの worktree には SwitchCreate も Detach もしない
	want := []string{"Fetch", "DefaultBranch", "BranchExists", "AddDetachedWorktree"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	repoDir := abs("/ghq/github.com/kukv/br-cluster")
	for _, c := range e.git.Calls[:3] {
		if c.RepoDir != repoDir {
			t.Fatalf("call = %+v", c)
		}
	}
	if be := e.git.Calls[2]; be.Branch != tk.Branch {
		t.Fatalf("BranchExists = %+v", be)
	}
	if add := e.git.Calls[3]; add.RepoDir != repoDir || add.Path.String() != "/ws/alpha/tasks/fix-login/br-cluster" || add.Branch.String() != "main" {
		t.Fatalf("AddDetachedWorktree = %+v", add)
	}
}

func TestPromoteWithoutRepos(t *testing.T) {
	e := newEnv(t)
	tk := branchedTask(t, e)
	// 足すリポが無ければ ghq も使わない
	withoutGhq(e)

	got, err := e.svc.Promote(context.Background(), promoteInput(tk.ID))
	if err != nil {
		t.Fatal(err)
	}
	if len(e.git.Calls) != 0 {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	if !got.IsOrchestrated() || !slices.Equal(checkoutNames(got.Checkouts), []string{"tsumugi"}) {
		t.Fatalf("got = %+v", got)
	}
	if !slices.Equal(e.pub.Events(), []app.Event{app.TaskChanged{Task: tk.ID}}) {
		t.Fatalf("events = %v", e.pub.Events())
	}
}

func TestPromoteTwiceConflicts(t *testing.T) {
	t.Run("昇格したタスク", func(t *testing.T) {
		e := newEnv(t)
		tk := branchedTask(t, e)
		if _, err := e.svc.Promote(context.Background(), promoteInput(tk.ID)); err != nil {
			t.Fatal(err)
		}

		_, err := e.svc.Promote(context.Background(), promoteInput(tk.ID, "/ghq/github.com/kukv/br-cluster"))
		if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "もうオーケストレーターがいます") {
			t.Fatalf("err = %v", err)
		}
		// fetch の前に断る
		if len(e.git.Calls) != 0 || len(e.pub.Events()) != 1 {
			t.Fatalf("calls=%v events=%v", e.git.Methods(), e.pub.Events())
		}
	})

	t.Run("fetch の最中に昇格した", func(t *testing.T) {
		e := newEnv(t)
		tk := branchedTask(t, e)
		ctx := context.Background()

		// 1 つ目の fetch の最中に、2 つ目(足すリポ 0 個)を通す。fetch を mu の中でしていれば 2 つ目は待たされる
		fetched := false
		e.git.Fail = func(c tasktest.Call) error {
			if c.Method != "Fetch" || fetched {
				return nil
			}
			fetched = true
			second := make(chan error, 1)
			go func() {
				_, err := e.svc.Promote(ctx, promoteInput(tk.ID))
				second <- err
			}()
			select {
			case err := <-second:
				if err != nil {
					t.Errorf("2 つ目: %v", err)
				}
			case <-time.After(2 * time.Second):
				t.Error("fetch のあいだ、ほかの昇格が待たされた")
			}
			return nil
		}

		_, err := e.svc.Promote(ctx, promoteInput(tk.ID, "/ghq/github.com/kukv/br-cluster"))
		if !errors.Is(err, domain.ErrConflict) {
			t.Fatalf("err = %v", err)
		}
		// mu を取ってから引き直して断り、worktree を作らない
		if add := e.git.Called("AddDetachedWorktree"); len(add) != 0 {
			t.Fatalf("AddDetachedWorktree = %+v", add)
		}
		saved := must(e.tasks.Find(ctx, tk.ID))
		if !saved.IsOrchestrated() || !slices.Equal(checkoutNames(saved.Checkouts), []string{"tsumugi"}) || len(e.pub.Events()) != 1 {
			t.Fatalf("saved=%+v events=%v", saved, e.pub.Events())
		}
	})
}

func TestPromoteRollbackKeepsSoloWorktree(t *testing.T) {
	brCluster := abs("/ws/alpha/tasks/fix-login/br-cluster")
	structure := abs("/ws/alpha/tasks/fix-login/structure")

	// requireSoloKept は、タスクのディレクトリとソロの worktree を消していないことを確かめる。
	requireSoloKept := func(t *testing.T, e *env, tk task.Task) {
		t.Helper()
		if slices.Contains(e.dirs.Removed, tk.Dir) || slices.Contains(e.dirs.Removed, abs(soloWorktree)) {
			t.Fatalf("removed = %v", e.dirs.Removed)
		}
		if !e.dirs.Present[tk.Dir] || !e.dirs.Present[abs(soloWorktree)] {
			t.Fatalf("present = %v", e.dirs.Present)
		}
		for _, rm := range e.git.Called("RemoveWorktree") {
			if rm.Path == abs(soloWorktree) {
				t.Fatalf("RemoveWorktree = %+v", rm)
			}
		}
		requireStillSolo(t, e, tk.ID)
	}

	t.Run("2 つ目の worktree が作れない", func(t *testing.T) {
		e := newEnv(t)
		tk := branchedTask(t, e)
		boom := errors.New("worktree add failed")
		failing := true
		e.git.Fail = func(c tasktest.Call) error {
			if failing && c.Method == "AddDetachedWorktree" && c.Path == structure {
				// git が途中までディレクトリを作って失敗した
				e.dirs.Present[structure] = true
				return boom
			}
			return nil
		}

		_, err := e.svc.Promote(context.Background(), promoteInput(tk.ID, "/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure"))
		if !errors.Is(err, boom) {
			t.Fatalf("err = %v", err)
		}
		// 作れた 1 つ目は worktree ごと消し、失敗した 2 つ目は残ったディレクトリだけを消す
		rm := e.git.Called("RemoveWorktree")
		if !slices.Equal(paths(rm), []fspath.Abs{brCluster}) || !rm[0].Force || rm[0].RepoDir.String() != "/ghq/github.com/kukv/br-cluster" {
			t.Fatalf("RemoveWorktree = %+v", rm)
		}
		if !slices.Equal(e.dirs.Removed, []fspath.Abs{brCluster, structure}) || e.dirs.Present[structure] {
			t.Fatalf("removed = %v, present = %v", e.dirs.Removed, e.dirs.Present)
		}
		requireSoloKept(t, e, tk)

		// 残ったディレクトリに断られず、やり直せば昇格できる
		failing = false
		if _, err := e.svc.Promote(context.Background(), promoteInput(tk.ID, "/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure")); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("保存に失敗した", func(t *testing.T) {
		e := newEnv(t)
		tk := branchedTask(t, e)
		e.tasks.UpdateErr = errors.New("update failed")

		_, err := e.svc.Promote(context.Background(), promoteInput(tk.ID, "/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure"))
		if !errors.Is(err, e.tasks.UpdateErr) {
			t.Fatalf("err = %v", err)
		}
		if rm := e.git.Called("RemoveWorktree"); !slices.Equal(paths(rm), []fspath.Abs{brCluster, structure}) {
			t.Fatalf("RemoveWorktree = %+v", rm)
		}
		if !slices.Equal(e.dirs.Removed, []fspath.Abs{brCluster, structure}) {
			t.Fatalf("removed = %v", e.dirs.Removed)
		}
		requireSoloKept(t, e, tk)

		// 足した分を片づけたので、やり直せば同じ置き場所で昇格できる
		e.tasks.UpdateErr = nil
		got, err := e.svc.Promote(context.Background(), promoteInput(tk.ID, "/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure"))
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(checkoutNames(got.Checkouts), []string{"tsumugi", "br-cluster", "structure"}) {
			t.Fatalf("checkouts = %v", checkoutNames(got.Checkouts))
		}
	})
}

func TestPromotePickErrors(t *testing.T) {
	added := []string{"/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure"}
	cases := []struct {
		name  string
		setup func(e *env)
		check func(t *testing.T, err error)
	}{
		{
			name:  "fetch に失敗した",
			setup: func(e *env) { e.git.Errs["Fetch"] = errors.New("fetch failed") },
			check: func(t *testing.T, err error) {
				var ff *apptask.FetchFailedError
				if !errors.As(err, &ff) || len(ff.Repos) != 2 || ff.Repos[0].String() != added[0] || ff.Repos[1].String() != added[1] {
					t.Fatalf("err = %v", err)
				}
			},
		},
		{
			name:  "デフォルトブランチが分からない",
			setup: func(e *env) { e.git.Default = branch.Name{} },
			check: func(t *testing.T, err error) {
				var nb *apptask.NeedBaseError
				if !errors.As(err, &nb) || nb.Repo.String() != added[0] {
					t.Fatalf("err = %v", err)
				}
			},
		},
		{
			name: "タスクのブランチと同じ名前のブランチが足すリポにある",
			setup: func(e *env) {
				e.git.Branches[tasktest.Ref{RepoDir: abs("/ghq/github.com/kukv/structure"), Branch: fixLogin}] = true
			},
			check: func(t *testing.T, err error) {
				if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "/ghq/github.com/kukv/structure") {
					t.Fatalf("err = %v", err)
				}
			},
		},
		{
			name:  "置き場所のディレクトリがある",
			setup: func(e *env) { e.dirs.Present[abs("/ws/alpha/tasks/fix-login/structure")] = true },
			check: func(t *testing.T, err error) {
				if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "/ws/alpha/tasks/fix-login/structure") {
					t.Fatalf("err = %v", err)
				}
			},
		},
		{
			name:  "ghq が見つからない",
			setup: withoutGhq,
			check: func(t *testing.T, err error) {
				if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "ghq") {
					t.Fatalf("err = %v", err)
				}
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			tk := branchedTask(t, e)
			tc.setup(e)

			_, err := e.svc.Promote(context.Background(), promoteInput(tk.ID, added...))
			tc.check(t, err)
			// 足すリポだけを fetch し、どれも worktree を作らない
			for _, f := range e.git.Called("Fetch") {
				if f.RepoDir.String() == "/ghq/github.com/kukv/tsumugi" {
					t.Fatalf("Fetch = %+v", f)
				}
			}
			if add := e.git.Called("AddDetachedWorktree"); len(add) != 0 {
				t.Fatalf("AddDetachedWorktree = %+v", add)
			}
			requireStillSolo(t, e, tk.ID)
		})
	}
}

// ブランチ名がまだ決まっていなければ、足すリポのブランチは調べない(決めるときに、足したリポも含めて調べる)。
func TestPromoteUndecidedSkipsBranchCheck(t *testing.T) {
	e := newEnv(t)
	tk := unbranchedSolo(t, e)
	e.git.Branches[tasktest.Ref{RepoDir: abs(brClusterRepoDir), Branch: fixLogin}] = true

	got, err := e.svc.Promote(context.Background(), promoteInput(tk.ID, "/ghq/github.com/kukv/br-cluster"))
	if err != nil || !got.IsOrchestrated() {
		t.Fatalf("got = %+v, err = %v", got, err)
	}
	if be := e.git.Called("BranchExists"); len(be) != 0 {
		t.Fatalf("BranchExists = %+v", be)
	}
}

func TestPromoteChecksBranchDecidedDuringFetch(t *testing.T) {
	e := newEnv(t)
	tk := unbranchedSolo(t, e)
	ctx := context.Background()
	br := must(branch.NewName("align-url"))
	e.git.Branches[tasktest.Ref{RepoDir: abs(brClusterRepoDir), Branch: br}] = true

	// 足すリポの fetch の最中に、ソロのエージェントがブランチを切る
	e.git.Fail = func(c tasktest.Call) error {
		if c.Method != "Fetch" {
			return nil
		}
		cut := make(chan error, 1)
		go func() {
			_, err := e.svc.CutBranch(ctx, tk.ID, tk.Agents[0].ID, br)
			cut <- err
		}()
		select {
		case err := <-cut:
			if err != nil {
				t.Errorf("CutBranch: %v", err)
			}
		case <-time.After(2 * time.Second):
			t.Error("fetch のあいだ、CutBranch が待たされた")
		}
		return nil
	}

	_, err := e.svc.Promote(ctx, promoteInput(tk.ID, "/ghq/github.com/kukv/br-cluster"))
	want := "同じ名前のブランチが " + brClusterRepoDir + " にすでにあります: align-url"
	if !errors.Is(err, domain.ErrConflict) || !strings.HasSuffix(err.Error(), want) {
		t.Fatalf("err = %v", err)
	}
	if add := e.git.Called("AddDetachedWorktree"); len(add) != 0 {
		t.Fatalf("AddDetachedWorktree = %+v", add)
	}
	if saved := must(e.tasks.Find(ctx, tk.ID)); !saved.IsSolo() || saved.Branch != br {
		t.Fatalf("saved = %+v", saved)
	}
}
