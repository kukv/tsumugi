package settings_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func TestNewLocations(t *testing.T) {
	abs := func(raw string) fspath.Abs {
		t.Helper()
		return fspathtest.Abs(t, raw)
	}

	if _, err := settings.NewLocations(nil, abs("/w")); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("置き場所が 0 個: err = %v, want ErrValidation", err)
	}
	if _, err := settings.NewLocations([]fspath.Abs{abs("/a")}, fspath.Abs{}); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("ワークスペースの置き場所が無い: err = %v, want ErrValidation", err)
	}
	got, err := settings.NewLocations([]fspath.Abs{abs("/a"), abs("/A"), abs("/b")}, abs("/w"))
	if err != nil {
		t.Fatal(err)
	}
	if want := []fspath.Abs{abs("/a"), abs("/b")}; !slices.Equal(got.RepoRoots, want) {
		t.Errorf("RepoRoots = %v, want %v", got.RepoRoots, want)
	}

	if (settings.Settings{}).Ready() {
		t.Error("置き場所が無いのに Ready")
	}
	if !(settings.Settings{Locations: got}).Ready() {
		t.Error("置き場所があるのに Ready でない")
	}
}
