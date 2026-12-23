package workspace_test

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/app/workspace/workspacetest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/domain/task"
	dws "github.com/kukv/tsumugi/internal/domain/workspace"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func mustAbs(t *testing.T, raw string) fspath.Abs {
	t.Helper()
	return fspathtest.Abs(t, raw)
}

func mustName(t *testing.T, raw string) dws.Name {
	t.Helper()
	n, err := dws.NewName(raw)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// ready は置き場所が整った設定を返す。
func ready(t *testing.T) *workspacetest.Settings {
	t.Helper()
	l, err := settings.NewLocations([]fspath.Abs{mustAbs(t, "/repos/a"), mustAbs(t, "/repos/b")}, mustAbs(t, "/ws"))
	if err != nil {
		t.Fatal(err)
	}
	return &workspacetest.Settings{Value: settings.Settings{Locations: l}}
}

func TestImportOnce(t *testing.T) {
	ctx := context.Background()
	found := dws.Open(mustName(t, "alpha"), mustAbs(t, "/ws/alpha"), nil)
	repo := &workspacetest.Repository{}
	dirs := &workspacetest.Dirs{Found: []dws.Workspace{found}}
	st := ready(t)
	svc := workspace.NewService(repo, dirs, &workspacetest.RepoScanner{}, st, &workspacetest.Tasks{})

	if err := svc.ImportOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if len(repo.Items) != 1 || repo.Items[0].Name != found.Name || !repo.ImportedFlag {
		t.Fatalf("saved=%v imported=%v", repo.Items, repo.ImportedFlag)
	}
	if dirs.ScanRoots[0] != st.Value.Locations.WorkspaceRoot || !slices.Equal(dirs.ScanRepos[0], st.Value.Locations.RepoRoots) {
		t.Fatalf("Scan(%v, %v)", dirs.ScanRoots, dirs.ScanRepos)
	}
	if err := svc.ImportOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if dirs.ScanCalls != 1 {
		t.Fatalf("Scan calls = %d, want 1", dirs.ScanCalls)
	}
}

func TestImportOnceWaitsForSettings(t *testing.T) {
	ctx := context.Background()
	found := dws.Open(mustName(t, "alpha"), mustAbs(t, "/ws/alpha"), nil)
	repo := &workspacetest.Repository{}
	dirs := &workspacetest.Dirs{Found: []dws.Workspace{found}}
	st := &workspacetest.Settings{}
	svc := workspace.NewService(repo, dirs, &workspacetest.RepoScanner{}, st, &workspacetest.Tasks{})

	if err := svc.ImportOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if dirs.ScanCalls != 0 || repo.ImportedFlag || len(repo.Items) != 0 {
		t.Fatalf("整う前: Scan=%d imported=%v items=%v", dirs.ScanCalls, repo.ImportedFlag, repo.Items)
	}

	st.Value = ready(t).Value
	if err := svc.ImportOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if dirs.ScanCalls != 1 || !repo.ImportedFlag || len(repo.Items) != 1 {
		t.Fatalf("整ったあと: Scan=%d imported=%v items=%v", dirs.ScanCalls, repo.ImportedFlag, repo.Items)
	}
}

func TestCreateUsesWorkspaceRoot(t *testing.T) {
	ctx := context.Background()
	repo := &workspacetest.Repository{}
	dirs := &workspacetest.Dirs{}
	st := &workspacetest.Settings{}
	svc := workspace.NewService(repo, dirs, &workspacetest.RepoScanner{}, st, &workspacetest.Tasks{})

	if _, err := svc.Create(ctx, mustName(t, "alpha")); !errors.Is(err, workspace.ErrNotReady) || !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("整う前: err = %v, want ErrNotReady", err)
	}
	if len(dirs.CreateCalls) != 0 || len(repo.Items) != 0 {
		t.Fatalf("整う前に作った: calls=%v items=%v", dirs.CreateCalls, repo.Items)
	}

	st.Value = ready(t).Value
	w, err := svc.Create(ctx, mustName(t, "alpha"))
	if err != nil {
		t.Fatal(err)
	}
	if len(dirs.CreateRoots) != 1 || dirs.CreateRoots[0] != st.Value.Locations.WorkspaceRoot {
		t.Fatalf("Create の root = %v, want %v", dirs.CreateRoots, st.Value.Locations.WorkspaceRoot)
	}
	if w.Dir != mustAbs(t, "/ws/alpha") || len(repo.Items) != 1 {
		t.Fatalf("w=%+v items=%v", w, repo.Items)
	}
}

func TestReposPassesRootsAndSkip(t *testing.T) {
	ctx := context.Background()
	p, err := repo.NewPath(fspathtest.Path("/repos/a/tsumugi"))
	if err != nil {
		t.Fatal(err)
	}
	want := []repo.Candidate{{Dir: p.Dir(), Path: p}}
	rs := &workspacetest.RepoScanner{Candidates: want}
	st := &workspacetest.Settings{}
	svc := workspace.NewService(&workspacetest.Repository{}, &workspacetest.Dirs{}, rs, st, &workspacetest.Tasks{})

	got, err := svc.Repos(ctx)
	if err != nil || got == nil || len(got) != 0 || rs.Calls != 0 {
		t.Fatalf("整う前: got=%#v err=%v calls=%d, want 空で探さない", got, err, rs.Calls)
	}

	st.Value = ready(t).Value
	got, err = svc.Repos(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	if !slices.Equal(rs.Roots, st.Value.Locations.RepoRoots) || rs.Skip != st.Value.Locations.WorkspaceRoot {
		t.Fatalf("Scan(%v, %v)", rs.Roots, rs.Skip)
	}
}

func TestSettingsLoadErrorIsReturned(t *testing.T) {
	ctx := context.Background()
	st := &workspacetest.Settings{Err: errors.New("boom")}
	svc := workspace.NewService(&workspacetest.Repository{}, &workspacetest.Dirs{}, &workspacetest.RepoScanner{}, st, &workspacetest.Tasks{})
	if err := svc.ImportOnce(ctx); !errors.Is(err, st.Err) {
		t.Errorf("ImportOnce: err = %v", err)
	}
	if _, err := svc.Create(ctx, mustName(t, "alpha")); !errors.Is(err, st.Err) {
		t.Errorf("Create: err = %v", err)
	}
	if _, err := svc.Repos(ctx); !errors.Is(err, st.Err) {
		t.Errorf("Repos: err = %v", err)
	}
}

func TestCreateWorkspaceConflict(t *testing.T) {
	conflict := errors.Join(domain.ErrConflict, errors.New("exists"))
	repo := &workspacetest.Repository{}
	dirs := &workspacetest.Dirs{CreateErr: conflict}
	svc := workspace.NewService(repo, dirs, &workspacetest.RepoScanner{}, ready(t), &workspacetest.Tasks{})

	_, err := svc.Create(context.Background(), mustName(t, "alpha"))
	if err != conflict {
		t.Fatalf("err = %v, want the Dirs error as-is", err)
	}
	if len(repo.Items) != 0 {
		t.Fatalf("saved %v", repo.Items)
	}
}

// closeFixture は ws を 1 つだけ持つ Service とフェイクを返す。
func closeFixture(t *testing.T, onlyLinks bool, tasks ...task.Task) (*workspace.Service, *workspacetest.Repository, *workspacetest.Dirs, dws.Workspace) {
	t.Helper()
	w := dws.Open(mustName(t, "alpha"), mustAbs(t, "/ws/alpha"), nil)
	repo := &workspacetest.Repository{Items: []dws.Workspace{w}}
	dirs := &workspacetest.Dirs{OnlyLinks: onlyLinks}
	return workspace.NewService(repo, dirs, &workspacetest.RepoScanner{}, ready(t), &workspacetest.Tasks{Items: tasks}), repo, dirs, w
}

func TestCloseRemovesRecordAndDir(t *testing.T) {
	svc, repo, dirs, w := closeFixture(t, true)
	kept, err := svc.Close(context.Background(), w.Name, true)
	if err != nil {
		t.Fatal(err)
	}
	if kept {
		t.Fatal("dirKept = true, want false")
	}
	if len(repo.Items) != 0 {
		t.Fatalf("record remains: %v", repo.Items)
	}
	if len(dirs.RemovedDirs) != 1 || dirs.RemovedDirs[0] != w.Dir {
		t.Fatalf("RemovedDirs = %v", dirs.RemovedDirs)
	}
}

func TestCloseKeepsDirWithOtherFiles(t *testing.T) {
	svc, repo, dirs, w := closeFixture(t, false)
	kept, err := svc.Close(context.Background(), w.Name, true)
	if err != nil {
		t.Fatal(err)
	}
	if !kept {
		t.Fatal("dirKept = false, want true")
	}
	if len(repo.Items) != 0 || len(dirs.RemovedDirs) != 0 {
		t.Fatalf("items=%v removed=%v", repo.Items, dirs.RemovedDirs)
	}
}

func TestCloseWithoutRemovingDir(t *testing.T) {
	svc, repo, dirs, w := closeFixture(t, true)
	kept, err := svc.Close(context.Background(), w.Name, false)
	if err != nil {
		t.Fatal(err)
	}
	if kept || dirs.RemoveCalls != 0 {
		t.Fatalf("kept=%v calls=%d", kept, dirs.RemoveCalls)
	}
	if len(repo.Items) != 0 {
		t.Fatalf("record remains: %v", repo.Items)
	}
}

func TestCloseRefusesWhenTasksRemain(t *testing.T) {
	w := dws.Open(mustName(t, "alpha"), mustAbs(t, "/ws/alpha"), nil)
	tk := task.Task{Workspace: w.Name}
	svc, repo, dirs, _ := closeFixture(t, true, tk)
	_, err := svc.Close(context.Background(), w.Name, true)
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want ErrConflict", err)
	}
	if len(repo.Items) != 1 || dirs.RemoveCalls != 0 {
		t.Fatalf("items=%v calls=%d", repo.Items, dirs.RemoveCalls)
	}
}

func TestCloseKeepsRecordWhenDirRemovalFails(t *testing.T) {
	svc, repo, dirs, w := closeFixture(t, true)
	dirs.RemoveErr = errors.New("boom")
	if _, err := svc.Close(context.Background(), w.Name, true); !errors.Is(err, dirs.RemoveErr) {
		t.Fatalf("err = %v", err)
	}
	if len(repo.Items) != 1 {
		t.Fatalf("record removed: %v", repo.Items)
	}
}

func TestCloseUnknownWorkspace(t *testing.T) {
	svc, _, _, _ := closeFixture(t, true)
	_, err := svc.Close(context.Background(), mustName(t, "nope"), true)
	if !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}
