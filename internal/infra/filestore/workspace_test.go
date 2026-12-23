package filestore_test

import (
	"context"
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/workspace"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func TestWorkspaceDelete(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	s := open(t, dir)
	keep := workspace.Open(wsName(t, "keep"), abs(t, fspathtest.Path("/w/keep")), nil)
	drop := workspace.Open(wsName(t, "drop"), abs(t, fspathtest.Path("/w/drop")), nil)
	for _, w := range []workspace.Workspace{keep, drop} {
		if err := s.Workspaces().Save(ctx, w); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Workspaces().Delete(ctx, drop.Name); err != nil {
		t.Fatal(err)
	}
	list, err := open(t, dir).Workspaces().List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Name != keep.Name {
		t.Fatalf("list = %v", list)
	}
}

func TestWorkspaceDeleteMissing(t *testing.T) {
	s := open(t, abs(t, t.TempDir()))
	if err := s.Workspaces().Delete(context.Background(), wsName(t, "nope")); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}
