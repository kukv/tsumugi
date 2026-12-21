package fspath_test

import (
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

func TestFspathNewAbs(t *testing.T) {
	if _, err := fspath.NewAbs("relative"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("relative: err = %v, want ErrValidation", err)
	}
	a, err := fspath.NewAbs("/a/../b")
	if err != nil {
		t.Fatal(err)
	}
	if a.String() != "/b" {
		t.Fatalf("String = %q, want /b", a.String())
	}
	if got := a.Join("c", "d").String(); got != "/b/c/d" {
		t.Fatalf("Join = %q", got)
	}
}
