package workspace_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

func TestWorkspaceNewName(t *testing.T) {
	for _, raw := range []string{"", "a/b", ".hidden"} {
		if _, err := workspace.NewName(raw); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("NewName(%q): err = %v, want ErrValidation", raw, err)
		}
	}
	if _, err := workspace.NewName("work"); err != nil {
		t.Fatal(err)
	}
}

func TestWorkspaceOpenSortsAndDedups(t *testing.T) {
	name, _ := workspace.NewName("work")
	dir, _ := fspath.NewAbs("/w/work")
	mk := func(s string) repo.Path {
		p, err := repo.NewPath(s)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	in := []repo.Path{mk("github.com/b/y"), mk("github.com/a/x"), mk("github.com/b/y")}
	ws := workspace.Open(name, dir, in)
	want := []repo.Path{mk("github.com/a/x"), mk("github.com/b/y")}
	if !slices.Equal(ws.Repos, want) {
		t.Fatalf("Repos = %v, want %v", ws.Repos, want)
	}
	if in[0] != mk("github.com/b/y") || len(in) != 3 {
		t.Fatalf("入力が書き換わった: %v", in)
	}
}
