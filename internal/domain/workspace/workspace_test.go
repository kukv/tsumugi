package workspace_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/workspace"
	"github.com/kukv/tsumugi/internal/fspathtest"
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
	dir, _ := fspath.NewAbs(fspathtest.Path("/w/work"))
	mk := func(s string) repo.Path {
		p, err := repo.NewPath(fspathtest.Path(s))
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	in := []repo.Path{mk("/ghq/github.com/b/y"), mk("/ghq/github.com/a/x"), mk("/ghq/github.com/b/y"), mk("/ghq/github.com/b/Y")}
	ws := workspace.Open(name, dir, in)
	want := []repo.Path{mk("/ghq/github.com/a/x"), mk("/ghq/github.com/b/Y")}
	if !slices.Equal(ws.Repos, want) {
		t.Fatalf("Repos = %v, want %v", ws.Repos, want)
	}
	if in[0] != mk("/ghq/github.com/b/y") || len(in) != 4 {
		t.Fatalf("入力が書き換わった: %v", in)
	}
	// 大文字と小文字だけが違うものは、間に別のリポが並んでもまとまる
	mixed := workspace.Open(name, dir, []repo.Path{mk("/g/B"), mk("/g/C"), mk("/g/b")})
	if want := []repo.Path{mk("/g/B"), mk("/g/C")}; !slices.Equal(mixed.Repos, want) {
		t.Fatalf("Repos = %v, want %v", mixed.Repos, want)
	}
}
