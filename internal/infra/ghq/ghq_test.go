package ghq

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestRoot(t *testing.T) {
	if _, err := exec.LookPath("ghq"); err != nil {
		t.Skip("ghq がない")
	}
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_SYSTEM", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	root := t.TempDir()
	t.Setenv("GHQ_ROOT", root)
	ctx := context.Background()
	gotRoot, err := Ghq{}.Root(ctx)
	if err != nil {
		t.Fatal(err)
	}
	want, _ := filepath.EvalSymlinks(root)
	got, _ := filepath.EvalSymlinks(gotRoot.String())
	if got != want {
		t.Fatalf("root: got %q want %q", got, want)
	}
}
