package branch_test

import (
	"errors"
	"os/exec"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
)

var (
	allowed  = []string{"fix-login", "feature/login", "a.b", "日本語"}
	rejected = []string{"", "-x", "a..b", "a b", "a/", "/a", "a//b", "a.lock", ".a", "a/.b", "@", "a@{b", "a~b", "a.", "a\tb"}
)

func TestBranchNewName(t *testing.T) {
	for _, raw := range allowed {
		if n, err := branch.NewName(raw); err != nil || n.String() != raw {
			t.Errorf("NewName(%q) = %q, %v; want ok", raw, n, err)
		}
	}
	for _, raw := range rejected {
		if _, err := branch.NewName(raw); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("NewName(%q): err = %v, want ErrValidation", raw, err)
		}
	}
}

func TestBranchNewNameMatchesGit(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git がない")
	}
	for _, raw := range append(append([]string{}, allowed...), rejected...) {
		if raw == "@" {
			// --branch は "@" を現在のブランチ(@{-0} 相当)に展開して成功するため比較できない。
			// "git branch @" は拒否するので、NewName は拒否のままにする。
			continue
		}
		// 空の作業ディレクトリで流し、"@" が現在のブランチに展開されないようにする
		cmd := exec.Command("git", "check-ref-format", "--branch", raw)
		cmd.Dir = t.TempDir()
		gitOK := cmd.Run() == nil
		_, err := branch.NewName(raw)
		if gitOK != (err == nil) {
			t.Errorf("%q: git ok=%v, NewName err=%v", raw, gitOK, err)
		}
	}
}

func TestBranchDirName(t *testing.T) {
	for in, want := range map[string]string{"feature/login": "feature-login", "a/b/c": "a-b-c", "plain": "plain"} {
		n, err := branch.NewName(in)
		if err != nil {
			t.Fatal(err)
		}
		if got := n.DirName(); got != want {
			t.Errorf("DirName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSuffixed(t *testing.T) {
	base, err := branch.NewName("feature/login")
	if err != nil {
		t.Fatal(err)
	}
	got, err := base.Suffixed(2)
	if err != nil || got.String() != "feature/login-2" {
		t.Fatalf("Suffixed(2) = %q, %v", got, err)
	}
	if _, err := base.Suffixed(1); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("Suffixed(1) err = %v", err)
	}
}
