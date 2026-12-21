package task_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

type env struct {
	svc      *apptask.Service
	tasks    *tasktest.Repository
	git      *tasktest.Git
	dirs     *tasktest.Dirs
	stopper  *tasktest.Stopper
	timeline *tasktest.Timeline
	statuses tasktest.Statuses
	in       apptask.CreateInput
}

// must はテストの準備で値オブジェクトを作るときの補助。失敗したらテストごと落とす。
func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func newEnv(t *testing.T) *env {
	t.Helper()
	wsName := must(workspace.NewName("alpha"))
	ws := workspace.Open(wsName, must(fspath.NewAbs("/ws/alpha")), nil)
	dirs := tasktest.NewDirs()
	e := &env{
		tasks:    &tasktest.Repository{},
		git:      &tasktest.Git{Dirs: dirs, Default: must(branch.NewName("main")), Errs: map[string]error{}, Existing: map[branch.Name]bool{}, Dirt: map[fspath.Abs]task.Dirtiness{}, BranchDirt: map[branch.Name]task.Dirtiness{}},
		dirs:     dirs,
		stopper:  &tasktest.Stopper{},
		timeline: &tasktest.Timeline{},
		statuses: tasktest.Statuses{},
		in: apptask.CreateInput{
			Workspace: wsName,
			Name:      must(branch.NewName("fix-login")),
			Repo:      must(repo.NewPath("github.com/kukv/tsumugi")),
		},
	}
	e.svc = apptask.NewService(apptask.Deps{
		Tasks:      e.tasks,
		Workspaces: tasktest.Workspaces{Items: []workspace.Workspace{ws}},
		Git:        e.git,
		Dirs:       e.dirs,
		GhqRoot:    must(fspath.NewAbs("/ghq")),
		Stopper:    e.stopper,
		Statuses:   e.statuses,
		Timeline:   e.timeline,
		NewTaskID:  task.NewID,
		NewAgentID: agent.NewID,
	})
	return e
}

func TestCreateSolo(t *testing.T) {
	e := newEnv(t)
	got, err := e.svc.Create(context.Background(), e.in)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Fetch", "DefaultBranch", "BranchExists", "AddDetachedWorktree", "SwitchCreate"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if !got.IsSolo() || len(e.tasks.Items) != 1 || e.tasks.Items[0].ID != got.ID {
		t.Fatalf("saved = %+v", e.tasks.Items)
	}
	if name := got.Agents[0].Name.String(); name != "tsumugi" {
		t.Fatalf("agent name = %s", name)
	}
}

func TestCreateNameWithSlash(t *testing.T) {
	e := newEnv(t)
	e.in.Name = must(branch.NewName("feature/login"))
	got, err := e.svc.Create(context.Background(), e.in)
	if err != nil {
		t.Fatal(err)
	}
	if got.Dir.String() != "/ws/alpha/tasks/feature-login" || got.Name.String() != "feature/login" {
		t.Fatalf("dir=%s name=%s", got.Dir, got.Name)
	}
	if got.Agents[0].Worktree.String() != "/ws/alpha/tasks/feature-login/tsumugi" {
		t.Fatalf("worktree = %s", got.Agents[0].Worktree)
	}
}

func TestCreateBranchExists(t *testing.T) {
	e := newEnv(t)
	e.git.Existing[e.in.Name] = true
	_, err := e.svc.Create(context.Background(), e.in)
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if slices.Contains(e.git.Methods(), "AddDetachedWorktree") || len(e.tasks.Items) != 0 {
		t.Fatalf("calls=%v saved=%v", e.git.Methods(), e.tasks.Items)
	}
}

func TestCreateNeedBase(t *testing.T) {
	e := newEnv(t)
	e.git.Default = branch.Name{}
	e.git.Remote = []branch.Name{must(branch.NewName("develop")), must(branch.NewName("trunk"))}

	_, err := e.svc.Create(context.Background(), e.in)
	var nb *apptask.NeedBaseError
	if !errors.As(err, &nb) {
		t.Fatalf("err = %v, want *NeedBaseError", err)
	}
	if !errors.Is(err, domain.ErrConflict) || !slices.Equal(nb.Candidates, e.git.Remote) {
		t.Fatalf("candidates = %v", nb.Candidates)
	}
	if len(e.tasks.Items) != 0 {
		t.Fatal("saved before base chosen")
	}

	e.in.Base = e.git.Remote[0]
	if _, err := e.svc.Create(context.Background(), e.in); err != nil {
		t.Fatal(err)
	}
	if got := e.tasks.Items[0].Agents[0].Base; got != e.in.Base {
		t.Fatalf("base = %s", got)
	}
}

func TestCreateCleansUpOnFailure(t *testing.T) {
	e := newEnv(t)
	boom := errors.New("switch failed")
	e.git.Errs["SwitchCreate"] = boom
	_, err := e.svc.Create(context.Background(), e.in)
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	last := e.git.Calls[len(e.git.Calls)-1]
	if last.Method != "RemoveWorktree" || !last.Force {
		t.Fatalf("last call = %+v", last)
	}
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0].String() != "/ws/alpha/tasks/fix-login" {
		t.Fatalf("removed = %v", e.dirs.Removed)
	}
	if len(e.tasks.Items) != 0 {
		t.Fatal("saved despite failure")
	}
}

func TestCreateFetchFailure(t *testing.T) {
	e := newEnv(t)
	boom := errors.New("network")
	e.git.Errs["Fetch"] = boom
	_, err := e.svc.Create(context.Background(), e.in)
	// 理由が分かるよう、ErrConflict に包んで git の失敗の文を添える
	if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "git fetch に失敗しました") || !strings.Contains(err.Error(), "network") {
		t.Fatalf("err = %v", err)
	}
	if slices.Contains(e.git.Methods(), "AddDetachedWorktree") {
		t.Fatal("worktree created")
	}
}

// createdTask は Create 済みのタスクと、その worktree を返す。
func createdTask(t *testing.T, e *env) task.Task {
	t.Helper()
	got, err := e.svc.Create(context.Background(), e.in)
	if err != nil {
		t.Fatal(err)
	}
	e.git.Calls = nil
	return got
}

func TestCloseBlocked(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)
	e.git.Dirt[tk.Agents[0].Worktree] = task.Dirtiness{Uncommitted: []string{" M a.go"}}

	err := e.svc.Close(context.Background(), tk.ID)
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if len(e.stopper.Stopped) != 0 || slices.Contains(e.git.Methods(), "RemoveWorktree") || len(e.tasks.Items) != 1 {
		t.Fatalf("stopped=%v calls=%v", e.stopper.Stopped, e.git.Methods())
	}
}

func TestCloseClean(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)

	if err := e.svc.Close(context.Background(), tk.ID); err != nil {
		t.Fatal(err)
	}
	// 止めたあとにもう一度確かめてから消す
	want := []string{"Dirtiness", "Dirtiness", "RemoveWorktree", "DeleteBranchIfMerged"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	// 閉じられると確かめたあとなので、サブモジュールがあっても消せるよう force で消す
	if !e.git.Calls[2].Force {
		t.Fatal("RemoveWorktree は force のはず")
	}
	id := tk.Agents[0].ID
	if !slices.Equal(e.stopper.Stopped, []agent.ID{id}) || !slices.Equal(e.timeline.Deleted, []agent.ID{id}) {
		t.Fatalf("stopped=%v timeline=%v", e.stopper.Stopped, e.timeline.Deleted)
	}
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0] != tk.Dir || len(e.tasks.Items) != 0 {
		t.Fatalf("removed=%v tasks=%v", e.dirs.Removed, e.tasks.Items)
	}
}

func TestCreateWithoutGhq(t *testing.T) {
	e := newEnv(t)
	e.svc = apptask.NewService(apptask.Deps{
		Tasks:      e.tasks,
		Workspaces: tasktest.Workspaces{Items: []workspace.Workspace{workspace.Open(e.in.Workspace, must(fspath.NewAbs("/ws/alpha")), nil)}},
		Git:        e.git,
		Dirs:       e.dirs,
		Stopper:    e.stopper,
		Statuses:   e.statuses,
		Timeline:   e.timeline,
		NewTaskID:  task.NewID,
		NewAgentID: agent.NewID,
	})
	_, err := e.svc.Create(context.Background(), e.in)
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want ErrConflict", err)
	}
	if len(e.git.Methods()) != 0 || len(e.tasks.Items) != 0 {
		t.Fatalf("calls=%v saved=%v", e.git.Methods(), e.tasks.Items)
	}
}

func TestCloseAfterWorktreeRemoved(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)
	// 利用者が worktree のディレクトリを手で消した
	delete(e.dirs.Present, tk.Agents[0].Worktree)

	if _, err := e.svc.CheckClose(context.Background(), tk.ID); err != nil {
		t.Fatalf("CheckClose: %v", err)
	}
	e.git.Calls = nil
	if err := e.svc.Close(context.Background(), tk.ID); err != nil {
		t.Fatal(err)
	}
	want := []string{"BranchDirtiness", "BranchDirtiness", "PruneWorktrees", "DeleteBranchIfMerged"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if len(e.tasks.Items) != 0 || len(e.timeline.Deleted) != 1 {
		t.Fatalf("tasks=%v timeline=%v", e.tasks.Items, e.timeline.Deleted)
	}
}

func TestCloseAfterWorktreeRemovedKeepsUnpushed(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)
	delete(e.dirs.Present, tk.Agents[0].Worktree)
	e.git.BranchDirt[tk.Name] = task.Dirtiness{Unpushed: 2}

	blockers, err := e.svc.CheckClose(context.Background(), tk.ID)
	if err != nil || len(blockers) != 1 || blockers[0].Dirtiness.Unpushed != 2 {
		t.Fatalf("blockers=%+v err=%v", blockers, err)
	}
	e.git.Calls = nil
	if err := e.svc.Close(context.Background(), tk.ID); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if slices.Contains(e.git.Methods(), "PruneWorktrees") || slices.Contains(e.git.Methods(), "DeleteBranchIfMerged") || len(e.tasks.Items) != 1 {
		t.Fatalf("calls=%v tasks=%v", e.git.Methods(), e.tasks.Items)
	}
}

func TestCloseRetryAfterPartialFailure(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)
	boom := errors.New("remove failed")
	e.dirs.Err = boom // worktree を消したあと、タスクのディレクトリを消すところで失敗する

	if err := e.svc.Close(context.Background(), tk.ID); !errors.Is(err, boom) {
		t.Fatalf("1 回目: err = %v", err)
	}
	if e.dirs.Present[tk.Agents[0].Worktree] || len(e.tasks.Items) != 1 {
		t.Fatalf("worktree だけ消えてタスクは残るはず: present=%v tasks=%v", e.dirs.Present, e.tasks.Items)
	}

	e.dirs.Err = nil
	e.git.Calls = nil
	if err := e.svc.Close(context.Background(), tk.ID); err != nil {
		t.Fatalf("2 回目: %v", err)
	}
	if slices.Contains(e.git.Methods(), "RemoveWorktree") || len(e.tasks.Items) != 0 {
		t.Fatalf("calls=%v tasks=%v", e.git.Methods(), e.tasks.Items)
	}
}

func TestCloseAgentInTerminal(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)
	e.statuses[tk.Agents[0].ID] = agent.StatusTerminal

	err := e.svc.Close(context.Background(), tk.ID)
	if !errors.Is(err, domain.ErrConflict) || !errors.Is(err, apptask.ErrAgentInTerminal) {
		t.Fatalf("err = %v", err)
	}
	if len(e.stopper.Stopped) != 0 || len(e.git.Methods()) != 0 || len(e.tasks.Items) != 1 {
		t.Fatalf("stopped=%v calls=%v tasks=%v", e.stopper.Stopped, e.git.Methods(), e.tasks.Items)
	}
}

func TestCreateTaskDirExists(t *testing.T) {
	e := newEnv(t)
	e.dirs.Present[must(fspath.NewAbs("/ws/alpha/tasks/fix-login"))] = true

	_, err := e.svc.Create(context.Background(), e.in)
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	// 利用者のディレクトリなので消さない
	if len(e.dirs.Removed) != 0 || slices.Contains(e.git.Methods(), "AddDetachedWorktree") {
		t.Fatalf("removed=%v calls=%v", e.dirs.Removed, e.git.Methods())
	}
}

func TestCreateAddWorktreeFailure(t *testing.T) {
	e := newEnv(t)
	boom := errors.New("worktree add failed")
	e.git.Errs["AddDetachedWorktree"] = boom

	_, err := e.svc.Create(context.Background(), e.in)
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	if slices.Contains(e.git.Methods(), "RemoveWorktree") {
		t.Fatalf("作れていない worktree を消そうとした: %v", e.git.Methods())
	}
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0].String() != "/ws/alpha/tasks/fix-login" {
		t.Fatalf("removed = %v", e.dirs.Removed)
	}
}

func TestCreateSaveFailure(t *testing.T) {
	e := newEnv(t)
	boom := errors.New("save failed")
	e.tasks.SaveErr = boom

	_, err := e.svc.Create(context.Background(), e.in)
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	last := e.git.Calls[len(e.git.Calls)-1]
	if last.Method != "RemoveWorktree" || !last.Force {
		t.Fatalf("last call = %+v", last)
	}
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0].String() != "/ws/alpha/tasks/fix-login" {
		t.Fatalf("removed = %v", e.dirs.Removed)
	}
}

func TestCloseDirtiedWhileStopping(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)
	// 止まる直前にエージェントがファイルを書いた
	e.stopper.OnStop = func(agent.ID) {
		e.git.Dirt[tk.Agents[0].Worktree] = task.Dirtiness{Uncommitted: []string{"?? late.txt"}}
	}

	err := e.svc.Close(context.Background(), tk.ID)
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if slices.Contains(e.git.Methods(), "RemoveWorktree") || len(e.dirs.Removed) != 0 || len(e.tasks.Items) != 1 {
		t.Fatalf("書いたばかりのファイルごと消した: calls=%v removed=%v tasks=%v", e.git.Methods(), e.dirs.Removed, e.tasks.Items)
	}
}
