package task_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/task"
)

func TestNewTitle(t *testing.T) {
	ok := map[string]string{
		"ログインの修正":                "ログインの修正",
		"  前後 の空白  ":             "前後 の空白",
		"   ":                    "",
		strings.Repeat("あ", 100): strings.Repeat("あ", 100),
	}
	for raw, want := range ok {
		got, err := task.NewTitle(raw)
		if err != nil || got.String() != want {
			t.Errorf("NewTitle(%q) = %q, %v; want %q", raw, got, err, want)
		}
	}
	for _, raw := range []string{"a\nb", "a\tb", strings.Repeat("あ", 101)} {
		if _, err := task.NewTitle(raw); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("NewTitle(%q): err = %v, want ErrValidation", raw, err)
		}
	}
}

func TestTaskDisplayName(t *testing.T) {
	tk := task.CreateSolo(task.NewID(), newWorkspace(t), mustTaskName(t, "fix-login"), newAgent(t, "tsumugi"))
	if got := tk.DisplayName(); got != "fix-login" {
		t.Errorf("付けていないときの DisplayName = %q", got)
	}
	title, err := task.NewTitle("ログインの修正")
	if err != nil {
		t.Fatal(err)
	}
	renamed := tk.Rename(title)
	if got := renamed.DisplayName(); got != "ログインの修正" {
		t.Errorf("付けたあとの DisplayName = %q", got)
	}
	if got := renamed.Rename(task.Title{}).DisplayName(); got != "fix-login" {
		t.Errorf("消したあとの DisplayName = %q", got)
	}
}
