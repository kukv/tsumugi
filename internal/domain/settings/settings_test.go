package settings_test

import (
	"errors"
	"os/exec"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
)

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
	path, _ := fspath.NewAbs("/tmp/a b/it's.sh")
	multi, _ := settings.NewTerminalCommand("{script}")
	got, err := exec.Command("sh", "-c", "printf '%s\\n' "+multi.Expand(path)).Output()
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != path.String()+"\n" {
		t.Errorf("展開後の出力 = %q, want %q", got, path.String()+"\n")
	}

	twice, _ := settings.NewTerminalCommand("{script} {script}")
	if got := twice.Expand(path); got != `'/tmp/a b/it'\''s.sh' '/tmp/a b/it'\''s.sh'` {
		t.Errorf("複数の {script}: %q", got)
	}
}
