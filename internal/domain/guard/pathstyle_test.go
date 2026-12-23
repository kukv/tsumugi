package guard_test

import (
	"testing"

	"github.com/kukv/tsumugi/internal/domain/guard"
)

func TestStyleOf(t *testing.T) {
	tests := []struct {
		worktree    string
		wantWindows bool
	}{
		{`C:\a`, true},
		{`c:/a`, true},
		{`\\srv\share`, true},
		{`/a`, false},
		{`/c/a`, false},
	}
	for _, tt := range tests {
		if got := guard.StyleOf(tt.worktree).IsWindows(); got != tt.wantWindows {
			t.Errorf("StyleOf(%q).IsWindows() = %v, want %v", tt.worktree, got, tt.wantWindows)
		}
	}
}

func TestKeyWindows(t *testing.T) {
	for _, p := range []string{`C:\Users\Me\WT`, `c:/users/me/wt/`, `/c/Users/me/wt`, `C:/Users//me/./wt`} {
		if got := guard.StyleWindows.Key(p); got != "c:/users/me/wt" {
			t.Errorf("Key(%q) = %q", p, got)
		}
	}
	if got := guard.StyleWindows.Key("/c"); got != "c:/" {
		t.Errorf(`Key("/c") = %q, want "c:/"`, got)
	}
	if guard.StyleUnix.Key("/A") == guard.StyleUnix.Key("/a") {
		t.Error("Unix の書き方は大文字と小文字を区別するはず")
	}
}
