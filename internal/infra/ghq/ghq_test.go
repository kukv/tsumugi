package ghq

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestParseList(t *testing.T) {
	got := parseList("/g/github.com/kukv/tsumugi\n\nbad line\ngithub.com/a/b\n/g/my app\n/g/gitlab.com/o/n\n")
	if len(got) != 2 || got[0].String() != "/g/github.com/kukv/tsumugi" || got[1].String() != "/g/gitlab.com/o/n" {
		t.Fatalf("got %v", got)
	}
	if empty := parseList(""); empty == nil || len(empty) != 0 {
		t.Fatalf("0 件は空のスライス: %#v", empty)
	}
}

func TestRootAndList(t *testing.T) {
	if _, err := exec.LookPath("ghq"); err != nil {
		t.Skip("ghq がない")
	}
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git がない")
	}
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_SYSTEM", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	root := t.TempDir()
	t.Setenv("GHQ_ROOT", root)
	repoDir := filepath.Join(root, "github.com", "o", "n")
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("git", "init", repoDir).CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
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
	list, err := Ghq{}.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 {
		t.Fatalf("list: %v", list)
	}
	if got, _ := filepath.EvalSymlinks(list[0].String()); got != filepath.Join(want, "github.com", "o", "n") {
		t.Fatalf("list: %v", list)
	}
}
