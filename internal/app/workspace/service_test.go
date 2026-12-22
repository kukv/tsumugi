package workspace_test

import (
	"context"
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/app/workspace/workspacetest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
	dws "github.com/kukv/tsumugi/internal/domain/workspace"
)

func mustAbs(t *testing.T, raw string) fspath.Abs {
	t.Helper()
	a, err := fspath.NewAbs(raw)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func mustName(t *testing.T, raw string) dws.Name {
	t.Helper()
	n, err := dws.NewName(raw)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func TestImportOnce(t *testing.T) {
	ctx := context.Background()
	found := dws.Open(mustName(t, "alpha"), mustAbs(t, "/ws/alpha"), nil)
	repo := &workspacetest.Repository{}
	dirs := &workspacetest.Dirs{Found: []dws.Workspace{found}}
	svc := workspace.NewService(repo, dirs, workspacetest.Ghq{}, &workspacetest.Tasks{})

	if err := svc.ImportOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if len(repo.Items) != 1 || repo.Items[0].Name != found.Name || !repo.ImportedFlag {
		t.Fatalf("saved=%v imported=%v", repo.Items, repo.ImportedFlag)
	}
	if err := svc.ImportOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if dirs.ScanCalls != 1 {
		t.Fatalf("Scan calls = %d, want 1", dirs.ScanCalls)
	}
}

func TestCreateWorkspaceConflict(t *testing.T) {
	conflict := errors.Join(domain.ErrConflict, errors.New("exists"))
	repo := &workspacetest.Repository{}
	dirs := &workspacetest.Dirs{Root: mustAbs(t, "/ws"), CreateErr: conflict}
	svc := workspace.NewService(repo, dirs, workspacetest.Ghq{}, &workspacetest.Tasks{})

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
	return workspace.NewService(repo, dirs, workspacetest.Ghq{}, &workspacetest.Tasks{Items: tasks}), repo, dirs, w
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
