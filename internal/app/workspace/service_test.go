package workspace_test

import (
	"context"
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/app/workspace/workspacetest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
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
	svc := workspace.NewService(repo, dirs, workspacetest.Ghq{})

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
	svc := workspace.NewService(repo, dirs, workspacetest.Ghq{})

	_, err := svc.Create(context.Background(), mustName(t, "alpha"))
	if err != conflict {
		t.Fatalf("err = %v, want the Dirs error as-is", err)
	}
	if len(repo.Items) != 0 {
		t.Fatalf("saved %v", repo.Items)
	}
}
