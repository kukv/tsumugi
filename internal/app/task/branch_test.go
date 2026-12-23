package task_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

const (
	soloRepoDir      = "/ghq/github.com/kukv/tsumugi"
	brClusterRepoDir = "/ghq/github.com/kukv/br-cluster"
)

// unbranchedSolo は、まだブランチの無いソロのタスク(worktree は detached)を保存して返す。
func unbranchedSolo(t *testing.T, e *env) task.Task {
	t.Helper()
	ctx := context.Background()
	main := must(branch.NewName("main"))
	if err := e.git.AddDetachedWorktree(ctx, abs(soloRepoDir), abs(soloWorktree), main); err != nil {
		t.Fatal(err)
	}
	a := agent.New(agent.NewID(), must(agent.NewName("tsumugi")), must(repo.NewPath(fspathtest.Path("/ghq/github.com/kukv/tsumugi"))),
		abs(soloRepoDir), abs(soloWorktree), branch.Name{}, main)
	tk := task.CreateSolo(task.NewID(), workspace.Open(e.in.Workspace, abs("/ws/alpha"), nil), e.in.Name, a)
	if err := e.tasks.Save(ctx, tk); err != nil {
		t.Fatal(err)
	}
	e.git.Calls = nil
	return tk
}

// promotedUndecided は、ブランチの無いソロに br-cluster を足して昇格したタスク(名前はまだ決まっていない)を返す。
func promotedUndecided(t *testing.T, e *env) task.Task {
	t.Helper()
	tk, err := e.svc.Promote(context.Background(), promoteInput(unbranchedSolo(t, e).ID, "/ghq/github.com/kukv/br-cluster"))
	if err != nil {
		t.Fatal(err)
	}
	e.git.Calls = nil
	return tk
}

func TestCutBranch(t *testing.T) {
	e := newEnv(t)
	tk := unbranchedSolo(t, e)
	id, br := tk.Agents[0].ID, must(branch.NewName("align-url"))

	got, err := e.svc.CutBranch(context.Background(), tk.ID, id, br)
	if err != nil || got != br {
		t.Fatalf("CutBranch = %q, %v", got, err)
	}
	sw := e.git.Called("SwitchCreate")
	if len(sw) != 1 || sw[0].Path != abs(soloWorktree) || sw[0].Branch != br {
		t.Fatalf("SwitchCreate = %+v", sw)
	}
	// mu の中なので、ネットワークには触れない
	if !slices.Equal(e.git.Methods(), []string{"BranchExists", "SwitchCreate"}) {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	saved := must(e.tasks.Find(context.Background(), tk.ID))
	if saved.Branch != br || saved.Agents[0].Branch != br || saved.Agents[0].ID != id {
		t.Fatalf("saved = %+v", saved)
	}
	if !slices.Equal(e.pub.Events(), []app.Event{app.TaskChanged{Task: tk.ID}}) {
		t.Fatalf("events = %v", e.pub.Events())
	}
}

// 昇格したタスクで別のリポが先に名前を決めたあとも、元のエージェントは同じ名前で切れる。
// 決めたリポにはもう同じ名前のブランチがあるので、確かめるのは自分のリポだけにする。
func TestCutBranchAfterDecidedElsewhere(t *testing.T) {
	e := newEnv(t)
	tk := promotedUndecided(t, e)
	br := must(branch.NewName("align-url"))
	must(e.svc.Spawn(context.Background(), tk.ID, "br-cluster", br))
	e.git.Calls = nil

	if got, err := e.svc.CutBranch(context.Background(), tk.ID, tk.Agents[0].ID, br); err != nil || got != br {
		t.Fatalf("CutBranch = %q, %v", got, err)
	}
	if be := e.git.Called("BranchExists"); len(be) != 1 || be[0].RepoDir != abs(soloRepoDir) || be[0].Branch != br {
		t.Fatalf("BranchExists = %+v", be)
	}
}

func TestCutBranchRejects(t *testing.T) {
	align := must(branch.NewName("align-url"))
	for name, tc := range map[string]struct {
		setup    func(t *testing.T, e *env) task.Task
		proposed string
		msg      string
	}{
		"もうブランチがある": {
			setup:    branchedTask,
			proposed: "align-url",
			msg:      "もうブランチ fix-login にいます。このまま作業してください",
		},
		"同じ名前のブランチが自分のリポにある": {
			setup: func(t *testing.T, e *env) task.Task {
				e.git.Branches[tasktest.Ref{RepoDir: abs(soloRepoDir), Branch: align}] = true
				return unbranchedSolo(t, e)
			},
			proposed: "align-url",
			msg:      "同じ名前のブランチが " + fspathtest.Path(soloRepoDir) + " にすでにあります: align-url。別の名前で呼び直してください",
		},
		"決まっている名前のブランチが自分のリポにある": {
			setup: func(t *testing.T, e *env) task.Task {
				tk := promotedUndecided(t, e)
				must(e.svc.Spawn(context.Background(), tk.ID, "br-cluster", align))
				e.git.Branches[tasktest.Ref{RepoDir: abs(soloRepoDir), Branch: align}] = true
				return tk
			},
			proposed: "align-url",
			msg:      "同じ名前のブランチが " + fspathtest.Path(soloRepoDir) + " にすでにあります: align-url。このタスクのブランチ名は決まっているので、利用者に知らせてください",
		},
		"名前を決めるとき、同じ名前のブランチがタスクのほかのリポにある": {
			setup: func(t *testing.T, e *env) task.Task {
				e.git.Branches[tasktest.Ref{RepoDir: abs(brClusterRepoDir), Branch: align}] = true
				return promotedUndecided(t, e)
			},
			proposed: "align-url",
			msg:      "同じ名前のブランチが " + fspathtest.Path(brClusterRepoDir) + " にすでにあります: align-url。別の名前で呼び直してください",
		},
		"別のリポで先に決まった名前と違う": {
			setup: func(t *testing.T, e *env) task.Task {
				tk := promotedUndecided(t, e)
				must(e.svc.Spawn(context.Background(), tk.ID, "br-cluster", align))
				return tk
			},
			proposed: "other",
			msg:      "このタスクのブランチ名は align-url に決まっています",
		},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			tk := tc.setup(t, e)
			e.git.Calls = nil
			before, events := must(e.tasks.Find(context.Background(), tk.ID)), len(e.pub.Events())

			_, err := e.svc.CutBranch(context.Background(), tk.ID, tk.Agents[0].ID, must(branch.NewName(tc.proposed)))
			if !errors.Is(err, domain.ErrConflict) || !strings.HasSuffix(err.Error(), ": "+tc.msg) {
				t.Fatalf("err = %v, want %q", err, tc.msg)
			}
			if sw := e.git.Called("SwitchCreate"); len(sw) != 0 || len(e.pub.Events()) != events {
				t.Fatalf("SwitchCreate=%+v events=%v", sw, e.pub.Events())
			}
			after := must(e.tasks.Find(context.Background(), tk.ID))
			if after.Branch != before.Branch || after.Agents[0].Branch != before.Agents[0].Branch {
				t.Fatalf("task=%q agent=%q", after.Branch, after.Agents[0].Branch)
			}
		})
	}
}

func TestCutBranchRollsBackOnSaveFailure(t *testing.T) {
	e := newEnv(t)
	tk := unbranchedSolo(t, e)
	id, br := tk.Agents[0].ID, must(branch.NewName("align-url"))
	e.tasks.UpdateErr = errors.New("update failed")

	if _, err := e.svc.CutBranch(context.Background(), tk.ID, id, br); !errors.Is(err, e.tasks.UpdateErr) {
		t.Fatalf("err = %v", err)
	}
	// エージェントが使っている worktree なので、origin/<base> に戻す Detach は使わない
	want := []string{"BranchExists", "SwitchCreate", "UndoSwitchCreate"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if undo := e.git.Calls[2]; undo.Path != abs(soloWorktree) || undo.Branch != br {
		t.Fatalf("UndoSwitchCreate = %+v", undo)
	}
	if !taskBranch(t, e, tk.ID).IsZero() || len(e.pub.Events()) != 0 {
		t.Fatalf("branch=%q events=%v", taskBranch(t, e, tk.ID), e.pub.Events())
	}

	e.tasks.UpdateErr = nil
	if got, err := e.svc.CutBranch(context.Background(), tk.ID, id, br); err != nil || got != br {
		t.Fatalf("やり直し = %q, %v", got, err)
	}
}

// 直列でなければ、Spawn と CutBranch が別々の名前でブランチを切る。
func TestCutBranchWaitsForInFlightSpawn(t *testing.T) {
	e := newEnv(t)
	tk := promotedUndecided(t, e)
	ctx := context.Background()
	align := must(branch.NewName("align-url"))

	cut := make(chan error, 1)
	e.git.Fail = func(c tasktest.Call) error {
		if c.Method == "SwitchCreate" && c.Branch == align {
			go func() {
				_, err := e.svc.CutBranch(ctx, tk.ID, tk.Agents[0].ID, must(branch.NewName("other")))
				cut <- err
			}()
			// 直列なら CutBranch は待たされるので、ここで少し待ってから続ける
			time.Sleep(100 * time.Millisecond)
		}
		return nil
	}
	if _, err := e.svc.Spawn(ctx, tk.ID, "br-cluster", align); err != nil {
		t.Fatal(err)
	}
	if err := <-cut; !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if sw := e.git.Called("SwitchCreate"); len(sw) != 1 {
		t.Fatalf("SwitchCreate = %+v", sw)
	}
}
