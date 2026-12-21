package repo_test

import (
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

func TestRepoNewPath(t *testing.T) {
	p, err := repo.NewPath("github.com/kukv/tsumugi")
	if err != nil {
		t.Fatal(err)
	}
	if p.Name() != "tsumugi" || p.Owner() != "kukv" || p.String() != "github.com/kukv/tsumugi" {
		t.Fatalf("got %q name=%q owner=%q", p, p.Name(), p.Owner())
	}
	for _, raw := range []string{"kukv/tsumugi", "github.com/kukv/tsumugi/x", "github.com/../x", "github.com/a b/x", ""} {
		if _, err := repo.NewPath(raw); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("NewPath(%q): err = %v, want ErrValidation", raw, err)
		}
	}
}
