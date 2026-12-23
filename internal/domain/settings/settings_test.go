package settings_test

import (
	"errors"
	"os/exec"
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

func TestTerminalCommand(t *testing.T) {
	for _, raw := range []string{"", "  ", "open -a Terminal"} {
		if _, err := settings.NewTerminalCommand(raw); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("NewTerminalCommand(%q): err = %v, want ErrValidation", raw, err)
		}
	}
	c, err := settings.NewTerminalCommand("  open -a Terminal {script}  ")
	if err != nil {
		t.Fatal(err)
	}
	if c.String() != "open -a Terminal {script}" {
		t.Errorf("String = %q", c.String())
	}

	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("sh がない")
	}
	path, _ := fspath.NewAbs(fspathtest.Path("/tmp/a b/it's.sh"))
	multi, _ := settings.NewTerminalCommand("{script}")
	got, err := exec.Command("sh", "-c", "printf '%s\\n' "+multi.Expand(path)).Output()
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != path.String()+"\n" {
		t.Errorf("展開後の出力 = %q, want %q", got, path.String()+"\n")
	}

	twice, _ := settings.NewTerminalCommand("{script} {script}")
	dir := fspathtest.Path("/tmp/a b/it")
	if got, want := twice.Expand(path), `'`+dir+`'\''s.sh' '`+dir+`'\''s.sh'`; got != want {
		t.Errorf("複数の {script}: %q, want %q", got, want)
	}
}
