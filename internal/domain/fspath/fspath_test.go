package fspath_test

import (
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func TestFspathNewAbs(t *testing.T) {
	if _, err := fspath.NewAbs("relative"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("relative: err = %v, want ErrValidation", err)
	}
	a, err := fspath.NewAbs(fspathtest.Path("/a/../b"))
	if err != nil {
		t.Fatal(err)
	}
	if a.String() != fspathtest.Path("/b") {
		t.Fatalf("String = %q, want /b", a.String())
	}
	if got := a.Join("c", "d").String(); got != fspathtest.Path("/b/c/d") {
		t.Fatalf("Join = %q", got)
	}
}
