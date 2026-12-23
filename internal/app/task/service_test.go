package task_test

import (
	"context"
	"errors"
	"fmt"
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
	"github.com/kukv/tsumugi/internal/fspathtest"
)

type env struct {
	svc      *apptask.Service
	tasks    *tasktest.Repository
	git      *tasktest.Git
	dirs     *tasktest.Dirs
	stopper  *tasktest.Stopper
	timeline *tasktest.Timeline
	outbox   *tasktest.Outbox
	pub      *tasktest.Publisher
	statuses tasktest.Statuses
	in       apptask.CreateInput
	deps     apptask.Deps // svc を作ったときの Deps(差し替えて作り直すため)
}

// must はテストの準備で値オブジェクトを作るときの補助。失敗したらテストごと落とす。
func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

// fixLogin はテストで切るブランチ名。タスク名 fix-login とは別に決める。
var fixLogin = must(branch.NewName("fix-login"))

func newEnv(t *testing.T) *env {
	t.Helper()
	wsName := must(workspace.NewName("alpha"))
	ws := workspace.Open(wsName, must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	dirs := tasktest.NewDirs()
	e := &env{
		tasks:    &tasktest.Repository{},
		git:      &tasktest.Git{Dirs: dirs, Default: must(branch.NewName("main")), Errs: map[string]error{}, Branches: map[tasktest.Ref]bool{}, Dirt: map[fspath.Abs]task.Dirtiness{}, BranchDirt: map[branch.Name]task.Dirtiness{}},
		dirs:     dirs,
		stopper:  &tasktest.Stopper{},
		timeline: &tasktest.Timeline{},
		outbox:   &tasktest.Outbox{},
		pub:      &tasktest.Publisher{},
		statuses: tasktest.Statuses{},
		in: apptask.CreateInput{
			Workspace: wsName,
			Name:      must(task.NewName("fix-login")),
			Repos:     choices("/ghq/github.com/kukv/tsumugi"),
		},
	}
	e.deps = apptask.Deps{
		Tasks:      e.tasks,
		Workspaces: tasktest.Workspaces{Items: []workspace.Workspace{ws}},
		Git:        e.git,
		Dirs:       e.dirs,
		Stopper:    e.stopper,
		Statuses:   e.statuses,
		Timeline:   e.timeline,
		Outbox:     e.outbox,
		Publisher:  e.pub,
		NewTaskID:  task.NewID,
		NewAgentID: agent.NewID,
	}
	e.svc = apptask.NewService(e.deps)
	return e
}

// choices は選んだリポの並び。Base はゼロ値(デフォルトブランチ)。
func choices(paths ...string) []apptask.RepoChoice {
	out := make([]apptask.RepoChoice, 0, len(paths))
	for _, p := range paths {
		out = append(out, apptask.RepoChoice{Repo: must(repo.NewPath(fspathtest.Path(p)))})
	}
	return out
}

func abs(p string) fspath.Abs { return must(fspath.NewAbs(fspathtest.Path(p))) }

// paths は呼び出しの Path を順に返す。
func paths(cs []tasktest.Call) []fspath.Abs {
	out := make([]fspath.Abs, 0, len(cs))
	for _, c := range cs {
		out = append(out, c.Path)
	}
	return out
}

func TestCreateSoloStartsWithoutBranch(t *testing.T) {
	e := newEnv(t)
	e.in.Name = must(task.NewName("ログインを直す"))
	got, err := e.svc.Create(context.Background(), e.in)
	if err != nil {
		t.Fatal(err)
	}
	// ブランチは変更するときに切るので、作るときは調べも切りもしない
	want := []string{"Fetch", "DefaultBranch", "AddDetachedWorktree"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if !got.IsSolo() || len(e.tasks.Items) != 1 || e.tasks.Items[0].ID != got.ID {
		t.Fatalf("saved = %+v", e.tasks.Items)
	}
	if got.Name != e.in.Name || !got.Branch.IsZero() || got.Dir != abs("/ws/alpha/tasks/ログインを直す") {
		t.Fatalf("name=%s branch=%s dir=%s", got.Name, got.Branch, got.Dir)
	}
	// ソロは前段と同じ形(チェックアウトもオーケストレーターも持たない)
	if len(got.Agents) != 1 || len(got.Checkouts) != 0 || len(got.Members()) != 1 {
		t.Fatalf("agents=%v checkouts=%v", got.Agents, got.Checkouts)
	}
	a := got.Agents[0]
	if a.Name.String() != "tsumugi" || !a.Role.IsAgent() || !a.Branch.IsZero() || a.Base.String() != "main" ||
		a.RepoDir.String() != fspathtest.Path("/ghq/github.com/kukv/tsumugi") || a.Worktree != got.Dir.Join("tsumugi") {
		t.Fatalf("agent = %+v", a)
	}
}

func TestCreateOrchestrated(t *testing.T) {
	e := newEnv(t)
	e.in.Repos = choices("/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure")

	got, err := e.svc.Create(context.Background(), e.in)
	if err != nil {
		t.Fatal(err)
	}
	// 全リポで fetch → base を確かめてから worktree を作る。ブランチはエージェントを増やすときに作る
	want := []string{"Fetch", "Fetch", "DefaultBranch", "DefaultBranch", "AddDetachedWorktree", "AddDetachedWorktree"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if !got.IsOrchestrated() || len(got.Checkouts) != 2 || len(got.Agents) != 0 {
		t.Fatalf("task = %+v", got)
	}
	if o := got.Orchestrator; !o.Role.IsOrchestrator() || o.Worktree != got.Dir || got.Dir.String() != fspathtest.Path("/ws/alpha/tasks/fix-login") {
		t.Fatalf("orchestrator = %+v dir=%s", o, got.Dir)
	}
	if len(e.tasks.Items) != 1 || e.tasks.Items[0].ID != got.ID {
		t.Fatalf("saved = %+v", e.tasks.Items)
	}
	adds := e.git.Called("AddDetachedWorktree")
	wantDirs := []fspath.Abs{abs("/ws/alpha/tasks/fix-login/br-cluster"), abs("/ws/alpha/tasks/fix-login/structure")}
	if !slices.Equal(paths(adds), wantDirs) || adds[1].RepoDir.String() != fspathtest.Path("/ghq/github.com/kukv/structure") || adds[1].Branch.String() != "main" {
		t.Fatalf("AddDetachedWorktree = %+v", adds)
	}
	if c := got.Checkouts[1]; c.Name.String() != "structure" || c.Worktree != wantDirs[1] || c.Base.String() != "main" {
		t.Fatalf("checkout = %+v", c)
	}
}

func TestCreateNoRepos(t *testing.T) {
	e := newEnv(t)
	e.in.Repos = nil
	if _, err := e.svc.Create(context.Background(), e.in); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("err = %v", err)
	}
	if len(e.git.Methods()) != 0 || len(e.tasks.Items) != 0 {
		t.Fatalf("calls=%v saved=%v", e.git.Methods(), e.tasks.Items)
	}
}

func TestCreateFetchFailureListsRepos(t *testing.T) {
	e := newEnv(t)
	e.in.Repos = choices("/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure", "/ghq/github.com/kukv/tsumugi")
	failing := []fspath.Abs{abs("/ghq/github.com/kukv/br-cluster"), abs("/ghq/github.com/kukv/tsumugi")}
	e.git.Fail = func(c tasktest.Call) error {
		if c.Method == "Fetch" && slices.Contains(failing, c.RepoDir) {
			return errors.New("network")
		}
		return nil
	}

	_, err := e.svc.Create(context.Background(), e.in)
	var ff *apptask.FetchFailedError
	if !errors.As(err, &ff) || !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want *FetchFailedError", err)
	}
	if !slices.Equal(ff.Repos, []repo.Path{e.in.Repos[0].Repo, e.in.Repos[2].Repo}) || len(ff.Causes) != 2 {
		t.Fatalf("repos = %v causes = %v", ff.Repos, ff.Causes)
	}
	// 理由が分かるよう、リポごとに git の失敗の文を添える
	if want := "次のリポジトリを取得できませんでした: " + fspathtest.Path("/ghq/github.com/kukv/br-cluster") + "（network）, " + fspathtest.Path("/ghq/github.com/kukv/tsumugi") + "（network）"; err.Error() != want {
		t.Fatalf("message = %q, want %q", err.Error(), want)
	}
	// 失敗したリポを全部集めてから返し、何も作らない
	if !slices.Equal(e.git.Methods(), []string{"Fetch", "Fetch", "Fetch"}) || len(e.tasks.Items) != 0 {
		t.Fatalf("calls=%v saved=%v", e.git.Methods(), e.tasks.Items)
	}
}

func TestCreateFetchCancelled(t *testing.T) {
	e := newEnv(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	e.git.Errs["Fetch"] = context.Canceled

	_, err := e.svc.Create(ctx, e.in)
	// 取り消しは利用者に見せる失敗ではないので、そのまま返す
	var ff *apptask.FetchFailedError
	if !errors.Is(err, context.Canceled) || errors.As(err, &ff) || errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
}

func TestCreateNeedBaseNamesRepo(t *testing.T) {
	e := newEnv(t)
	e.in.Repos = choices("/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure")
	e.git.Remote = []branch.Name{must(branch.NewName("develop"))}
	e.git.Fail = func(c tasktest.Call) error {
		if c.Method == "DefaultBranch" && c.RepoDir.String() == fspathtest.Path("/ghq/github.com/kukv/structure") {
			return fmt.Errorf("%w: default branch", domain.ErrNotFound)
		}
		return nil
	}

	_, err := e.svc.Create(context.Background(), e.in)
	var nb *apptask.NeedBaseError
	if !errors.As(err, &nb) || !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want *NeedBaseError", err)
	}
	if nb.Repo != e.in.Repos[1].Repo || !slices.Equal(nb.Candidates, e.git.Remote) {
		t.Fatalf("need base = %+v", nb)
	}
	if !strings.Contains(err.Error(), fspathtest.Path("/ghq/github.com/kukv/structure")) {
		t.Fatalf("message = %q", err.Error())
	}
	if slices.Contains(e.git.Methods(), "AddDetachedWorktree") || len(e.tasks.Items) != 0 {
		t.Fatalf("calls=%v saved=%v", e.git.Methods(), e.tasks.Items)
	}
}

func TestCreateCleansUpOnSecondWorktreeFailure(t *testing.T) {
	e := newEnv(t)
	e.in.Repos = choices("/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure")
	boom := errors.New("worktree add failed")
	e.git.Fail = func(c tasktest.Call) error {
		if c.Method == "AddDetachedWorktree" && c.RepoDir.String() == fspathtest.Path("/ghq/github.com/kukv/structure") {
			return boom
		}
		return nil
	}

	_, err := e.svc.Create(context.Background(), e.in)
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	// 作れた 1 つ目だけを、その本体から消す
	rm := e.git.Called("RemoveWorktree")
	if len(rm) != 1 || rm[0].Path.String() != fspathtest.Path("/ws/alpha/tasks/fix-login/br-cluster") || rm[0].RepoDir.String() != fspathtest.Path("/ghq/github.com/kukv/br-cluster") || !rm[0].Force {
		t.Fatalf("RemoveWorktree = %+v", rm)
	}
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0].String() != fspathtest.Path("/ws/alpha/tasks/fix-login") || len(e.tasks.Items) != 0 {
		t.Fatalf("removed=%v saved=%v", e.dirs.Removed, e.tasks.Items)
	}
}

func TestCreateOrchestratedSaveFailure(t *testing.T) {
	e := newEnv(t)
	e.in.Repos = choices("/ghq/github.com/kukv/br-cluster", "/ghq/github.com/kukv/structure")
	boom := errors.New("save failed")
	e.tasks.SaveErr = boom

	if _, err := e.svc.Create(context.Background(), e.in); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	if rm := e.git.Called("RemoveWorktree"); len(rm) != 2 {
		t.Fatalf("RemoveWorktree = %+v", rm)
	}
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0].String() != fspathtest.Path("/ws/alpha/tasks/fix-login") {
		t.Fatalf("removed = %v", e.dirs.Removed)
	}
}

func TestCreateNameWithSlash(t *testing.T) {
	e := newEnv(t)
	e.in.Name = must(task.NewName("feature/login"))
	got, err := e.svc.Create(context.Background(), e.in)
	if err != nil {
		t.Fatal(err)
	}
	if got.Dir.String() != fspathtest.Path("/ws/alpha/tasks/feature-login") || got.Name.String() != "feature/login" {
		t.Fatalf("dir=%s name=%s", got.Dir, got.Name)
	}
	if got.Agents[0].Worktree.String() != fspathtest.Path("/ws/alpha/tasks/feature-login/tsumugi") {
		t.Fatalf("worktree = %s", got.Agents[0].Worktree)
	}
}

// タスク名はブランチ名と別なので、同じ名前のブランチがあっても作れる。
func TestCreateIgnoresSameNamedBranch(t *testing.T) {
	for name, repos := range map[string][]apptask.RepoChoice{
		"ソロ":          choices("/ghq/github.com/kukv/tsumugi"),
		"オーケストレーターあり": choices("/ghq/github.com/kukv/tsumugi", "/ghq/github.com/kukv/structure"),
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			e.in.Repos = repos
			e.git.Branches[tasktest.Ref{RepoDir: abs(soloRepoDir), Branch: fixLogin}] = true
			got, err := e.svc.Create(context.Background(), e.in)
			if err != nil {
				t.Fatal(err)
			}
			if !got.Branch.IsZero() || len(e.tasks.Items) != 1 {
				t.Fatalf("branch=%s saved=%v", got.Branch, e.tasks.Items)
			}
		})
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
	if !errors.Is(err, domain.ErrConflict) || !slices.Equal(nb.Candidates, e.git.Remote) || nb.Repo != e.in.Repos[0].Repo {
		t.Fatalf("need base = %+v", nb)
	}
	if len(e.tasks.Items) != 0 {
		t.Fatal("saved before base chosen")
	}

	e.in.Repos[0].Base = e.git.Remote[0]
	if _, err := e.svc.Create(context.Background(), e.in); err != nil {
		t.Fatal(err)
	}
	if got := e.tasks.Items[0].Agents[0].Base; got != e.in.Repos[0].Base {
		t.Fatalf("base = %s", got)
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

// branchedTask は Create 済みのソロのタスクで、エージェントがブランチ fix-login を切ったあとのものを返す。
func branchedTask(t *testing.T, e *env) task.Task {
	t.Helper()
	ctx := context.Background()
	tk := createdTask(t, e)
	if err := e.git.SwitchCreate(ctx, tk.Agents[0].Worktree, fixLogin); err != nil {
		t.Fatal(err)
	}
	tk = must(tk.GiveBranch(tk.Agents[0].ID, fixLogin))
	if err := e.tasks.Save(ctx, tk); err != nil {
		t.Fatal(err)
	}
	e.git.Calls = nil
	return tk
}

func TestCloseBlocked(t *testing.T) {
	e := newEnv(t)
	tk := branchedTask(t, e)
	e.git.Dirt[tk.Agents[0].Worktree] = task.Dirtiness{Uncommitted: []string{" M a.go"}}

	err := e.svc.Close(context.Background(), tk.ID)
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if len(e.stopper.Retired) != 0 || slices.Contains(e.git.Methods(), "RemoveWorktree") || len(e.tasks.Items) != 1 {
		t.Fatalf("retired=%v calls=%v", e.stopper.Retired, e.git.Methods())
	}
}

func TestCloseClean(t *testing.T) {
	e := newEnv(t)
	tk := branchedTask(t, e)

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
	// 閉じる途中に届いたメッセージでプロセスを起こさないよう、Stop でなく Retire で止める
	if !slices.Equal(e.stopper.Retired, []agent.ID{id}) || len(e.stopper.Stopped) != 0 || len(e.stopper.Reinstated) != 0 {
		t.Fatalf("retired=%v stopped=%v reinstated=%v", e.stopper.Retired, e.stopper.Stopped, e.stopper.Reinstated)
	}
	if !slices.Equal(e.timeline.Deleted, []agent.ID{id}) || !slices.Equal(e.outbox.Deleted, []agent.ID{id}) {
		t.Fatalf("timeline=%v outbox=%v", e.timeline.Deleted, e.outbox.Deleted)
	}
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0] != tk.Dir || len(e.tasks.Items) != 0 {
		t.Fatalf("removed=%v tasks=%v", e.dirs.Removed, e.tasks.Items)
	}
}

func TestCloseWithoutBranch(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)

	// ブランチが無くても、未コミットか未 push があれば何も消さずに止める
	for name, dirt := range map[string]task.Dirtiness{
		"未コミット":  {Uncommitted: []string{" M a.go"}},
		"未 push": {Unpushed: 1},
	} {
		e.git.Dirt[tk.Agents[0].Worktree] = dirt
		if err := e.svc.Close(context.Background(), tk.ID); !errors.Is(err, domain.ErrConflict) {
			t.Fatalf("%s: err = %v", name, err)
		}
		if slices.Contains(e.git.Methods(), "RemoveWorktree") || len(e.stopper.Retired) != 0 || len(e.dirs.Removed) != 0 || len(e.tasks.Items) != 1 {
			t.Fatalf("%s: calls=%v removed=%v tasks=%v", name, e.git.Methods(), e.dirs.Removed, e.tasks.Items)
		}
	}

	delete(e.git.Dirt, tk.Agents[0].Worktree)
	e.git.Calls = nil
	if err := e.svc.Close(context.Background(), tk.ID); err != nil {
		t.Fatal(err)
	}
	// 消すブランチが無いので DeleteBranchIfMerged を呼ばない
	if want := []string{"Dirtiness", "Dirtiness", "RemoveWorktree"}; !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if !slices.Equal(e.dirs.Removed, []fspath.Abs{tk.Dir}) || len(e.tasks.Items) != 0 {
		t.Fatalf("removed=%v tasks=%v", e.dirs.Removed, e.tasks.Items)
	}
}

// 本体がどこにあっても、選んだリポの絶対パスがそのまま fetch とチェックアウトに使われる。
func TestCreateFetchesRepoDir(t *testing.T) {
	e := newEnv(t)
	e.in.Repos = choices("/src/api")
	got, err := e.svc.Create(context.Background(), e.in)
	if err != nil {
		t.Fatal(err)
	}
	if f := e.git.Called("Fetch"); len(f) != 1 || f[0].RepoDir != abs("/src/api") {
		t.Fatalf("Fetch = %+v", f)
	}
	if len(got.Agents) != 1 || got.Agents[0].RepoDir != abs("/src/api") {
		t.Fatalf("agents = %+v", got.Agents)
	}
}

func TestCloseAfterWorktreeRemoved(t *testing.T) {
	e := newEnv(t)
	tk := branchedTask(t, e)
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

func TestCloseWithoutBranchAfterWorktreeRemoved(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)
	// ブランチを切る前に、利用者が worktree のディレクトリを手で消した
	delete(e.dirs.Present, tk.Agents[0].Worktree)

	if blockers, err := e.svc.CheckClose(context.Background(), tk.ID); err != nil || len(blockers) != 0 {
		t.Fatalf("blockers=%+v err=%v", blockers, err)
	}
	e.git.Calls = nil
	if err := e.svc.Close(context.Background(), tk.ID); err != nil {
		t.Fatal(err)
	}
	// 数えるブランチも消すブランチも無いので、登録だけ prune で消す
	if want := []string{"PruneWorktrees"}; !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if !slices.Equal(e.dirs.Removed, []fspath.Abs{tk.Dir}) || len(e.tasks.Items) != 0 {
		t.Fatalf("removed=%v tasks=%v", e.dirs.Removed, e.tasks.Items)
	}
}

func TestCloseAfterWorktreeRemovedKeepsUnpushed(t *testing.T) {
	e := newEnv(t)
	tk := branchedTask(t, e)
	delete(e.dirs.Present, tk.Agents[0].Worktree)
	e.git.BranchDirt[tk.Branch] = task.Dirtiness{Unpushed: 2}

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
	tk := branchedTask(t, e)
	boom := errors.New("remove failed")
	e.dirs.Err = boom // worktree を消したあと、タスクのディレクトリを消すところで失敗する

	err := e.svc.Close(context.Background(), tk.ID)
	if !errors.Is(err, boom) {
		t.Fatalf("1 回目: err = %v", err)
	}
	// 引退させたまま途中で止まったので、もう一度閉じるよう利用者に伝える(画面に理由が出るよう ErrConflict で包む)
	if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "もう一度閉じてください") {
		t.Fatalf("1 回目: もう一度閉じるよう伝えるはず: %v", err)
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
	if len(e.stopper.Retired) != 0 || len(e.git.Methods()) != 0 || len(e.tasks.Items) != 1 {
		t.Fatalf("retired=%v calls=%v tasks=%v", e.stopper.Retired, e.git.Methods(), e.tasks.Items)
	}
}

func TestCreateTaskDirExists(t *testing.T) {
	e := newEnv(t)
	e.dirs.Present[must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/fix-login")))] = true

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
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0].String() != fspathtest.Path("/ws/alpha/tasks/fix-login") {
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
	// ブランチは作っていないので、worktree だけを消す
	if last := e.git.Calls[len(e.git.Calls)-1]; last.Method != "RemoveWorktree" || last.Path != abs(soloWorktree) || !last.Force {
		t.Fatalf("calls = %+v", e.git.Calls)
	}
	if slices.Contains(e.git.Methods(), "DeleteBranchIfMerged") {
		t.Fatalf("calls = %v", e.git.Methods())
	}
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0].String() != fspathtest.Path("/ws/alpha/tasks/fix-login") {
		t.Fatalf("removed = %v", e.dirs.Removed)
	}

	// 同じ名前でやり直せる
	e.tasks.SaveErr = nil
	if _, err := e.svc.Create(context.Background(), e.in); err != nil {
		t.Fatalf("やり直し: %v", err)
	}
}

func TestCloseDirtiedWhileStopping(t *testing.T) {
	e := newEnv(t)
	tk := branchedTask(t, e)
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
	// 閉じるのをやめたので、また送れるよう戻す
	if !slices.Equal(e.stopper.Reinstated, []agent.ID{tk.Agents[0].ID}) {
		t.Fatalf("reinstated = %v", e.stopper.Reinstated)
	}
}

func TestCloseRetiresBeforeStopping(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	a := spawn(t, e, tk.ID, "br-cluster")
	e.git.Calls = nil
	members := []agent.ID{tk.Orchestrator.ID, a.ID}
	// 止まる直前にエージェントがファイルを書いた
	e.stopper.OnStop = func(agent.ID) {
		e.git.Dirt[a.Worktree] = task.Dirtiness{Uncommitted: []string{"?? late.txt"}}
	}

	if err := e.svc.Close(context.Background(), tk.ID); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	// オーケストレーターも含めて全員を Retire し、閉じるのをやめたので全員を戻す
	if !slices.Equal(e.stopper.Retired, members) || !slices.Equal(e.stopper.Reinstated, members) || len(e.stopper.Stopped) != 0 {
		t.Fatalf("retired=%v reinstated=%v stopped=%v", e.stopper.Retired, e.stopper.Reinstated, e.stopper.Stopped)
	}
	if slices.Contains(e.git.Methods(), "RemoveWorktree") || len(e.dirs.Removed) != 0 || len(e.tasks.Items) != 1 {
		t.Fatalf("calls=%v removed=%v tasks=%v", e.git.Methods(), e.dirs.Removed, e.tasks.Items)
	}
}

func TestCloseOrchestratorInTerminal(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	e.statuses[tk.Orchestrator.ID] = agent.StatusTerminal

	if err := e.svc.Close(context.Background(), tk.ID); !errors.Is(err, apptask.ErrAgentInTerminal) {
		t.Fatalf("err = %v", err)
	}
	if len(e.stopper.Retired) != 0 || len(e.git.Methods()) != 0 || len(e.tasks.Items) != 1 {
		t.Fatalf("retired=%v calls=%v tasks=%v", e.stopper.Retired, e.git.Methods(), e.tasks.Items)
	}
}

func TestCloseOrchestrated(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	a := spawn(t, e, tk.ID, "br-cluster")
	e.git.Calls = nil
	members := []agent.ID{tk.Orchestrator.ID, a.ID}

	if err := e.svc.Close(context.Background(), tk.ID); err != nil {
		t.Fatal(err)
	}
	// 調べて消すのはエージェントの worktree と、使っていないチェックアウト(structure)
	want := []string{"Dirtiness", "Dirtiness", "Dirtiness", "Dirtiness", "RemoveWorktree", "RemoveWorktree", "DeleteBranchIfMerged"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	rm := e.git.Called("RemoveWorktree")
	if !slices.Equal(paths(rm), []fspath.Abs{a.Worktree, abs("/ws/alpha/tasks/fix-login/structure")}) ||
		rm[1].RepoDir.String() != fspathtest.Path("/ghq/github.com/kukv/structure") || !rm[1].Force {
		t.Fatalf("RemoveWorktree = %+v", rm)
	}
	// ブランチを消すのはエージェントの分だけ
	if del := e.git.Called("DeleteBranchIfMerged"); del[0].RepoDir != a.RepoDir || del[0].Branch != a.Branch {
		t.Fatalf("DeleteBranchIfMerged = %+v", del)
	}
	if !slices.Equal(e.stopper.Retired, members) || len(e.stopper.Reinstated) != 0 {
		t.Fatalf("retired=%v reinstated=%v", e.stopper.Retired, e.stopper.Reinstated)
	}
	if !slices.Equal(e.timeline.Deleted, members) || !slices.Equal(e.outbox.Deleted, members) {
		t.Fatalf("timeline=%v outbox=%v", e.timeline.Deleted, e.outbox.Deleted)
	}
	if len(e.dirs.Removed) != 1 || e.dirs.Removed[0] != tk.Dir || len(e.tasks.Items) != 0 {
		t.Fatalf("removed=%v tasks=%v", e.dirs.Removed, e.tasks.Items)
	}
}

func TestCloseOrchestratedIdleCheckoutRemoved(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	// 誰も使っていないチェックアウトのディレクトリを利用者が手で消した
	delete(e.dirs.Present, abs("/ws/alpha/tasks/fix-login/structure"))

	if err := e.svc.Close(context.Background(), tk.ID); err != nil {
		t.Fatal(err)
	}
	// detached なのでブランチのコミットを数えず、登録だけ prune で消す
	want := []string{"Dirtiness", "Dirtiness", "RemoveWorktree", "PruneWorktrees"}
	if !slices.Equal(e.git.Methods(), want) {
		t.Fatalf("calls = %v, want %v", e.git.Methods(), want)
	}
	if p := e.git.Called("PruneWorktrees")[0]; p.RepoDir.String() != fspathtest.Path("/ghq/github.com/kukv/structure") {
		t.Fatalf("PruneWorktrees = %+v", p)
	}
	if len(e.tasks.Items) != 0 {
		t.Fatalf("tasks = %v", e.tasks.Items)
	}
}

func TestCloseRetireFailureReinstatesAll(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	a := spawn(t, e, tk.ID, "br-cluster")
	e.git.Calls = nil
	boom := errors.New("stop failed")
	e.stopper.RetireErrs = map[agent.ID]error{a.ID: boom}
	members := []agent.ID{tk.Orchestrator.ID, a.ID}

	if err := e.svc.Close(context.Background(), tk.ID); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	// 止められなかったので閉じるのをやめ、先に Retire したオーケストレーターも含めて全員を戻す
	if !slices.Equal(e.stopper.Retired, members) || !slices.Equal(e.stopper.Reinstated, members) {
		t.Fatalf("retired=%v reinstated=%v", e.stopper.Retired, e.stopper.Reinstated)
	}
	// 止めたあとの確認にも進まない
	if !slices.Equal(e.git.Methods(), []string{"Dirtiness", "Dirtiness"}) || len(e.dirs.Removed) != 0 || len(e.tasks.Items) != 1 {
		t.Fatalf("calls=%v removed=%v tasks=%v", e.git.Methods(), e.dirs.Removed, e.tasks.Items)
	}
}

func TestCloseTerminalOpenedWhileRetiring(t *testing.T) {
	e := newEnv(t)
	tk := orchestratedTask(t, e)
	a := spawn(t, e, tk.ID, "br-cluster")
	e.git.Calls = nil
	members := []agent.ID{tk.Orchestrator.ID, a.ID}
	// 最初の確かめと Retire のあいだに、利用者がエージェントをターミナルで開いた
	e.stopper.OnStop = func(id agent.ID) {
		if id == tk.Orchestrator.ID {
			e.statuses[a.ID] = agent.StatusTerminal
		}
	}

	if err := e.svc.Close(context.Background(), tk.ID); !errors.Is(err, apptask.ErrAgentInTerminal) {
		t.Fatalf("err = %v", err)
	}
	// 閉じるのをやめたので全員を戻し、何も消さない
	if !slices.Equal(e.stopper.Retired, members) || !slices.Equal(e.stopper.Reinstated, members) {
		t.Fatalf("retired=%v reinstated=%v", e.stopper.Retired, e.stopper.Reinstated)
	}
	if slices.Contains(e.git.Methods(), "RemoveWorktree") || len(e.dirs.Removed) != 0 || len(e.tasks.Items) != 1 {
		t.Fatalf("calls=%v removed=%v tasks=%v", e.git.Methods(), e.dirs.Removed, e.tasks.Items)
	}
}
