package task_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/task"
)

func mustTaskName(t *testing.T, raw string) task.Name {
	t.Helper()
	n, err := task.NewName(raw)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func TestNameDirName(t *testing.T) {
	for in, want := range map[string]string{
		"ログインの callback URL を揃える": "ログインの-callback-URL-を揃える",
		"feature/login": "feature-login",
		"  fix-login  ": "fix-login",
		"A: B、C（仮）":     "A-B-C-仮",
		"v1.2_test":     "v1.2_test",
		"/.foo":         "foo", // 隠しディレクトリにしない
		"/.-.foo":       "foo",
		"か\u3099":       "か\u3099", // 濁点が結合文字に分かれていても落とさない
	} {
		n, err := task.NewName(in)
		if err != nil {
			t.Errorf("NewName(%q): %v", in, err)
			continue
		}
		if got := n.DirName(); got != want {
			t.Errorf("NewName(%q).DirName() = %q, want %q", in, got, want)
		}
	}
}

func TestNameTrimsSpace(t *testing.T) {
	if got := mustTaskName(t, "  ログインを 直す\n").String(); got != "ログインを 直す" {
		t.Errorf("String() = %q", got)
	}
}

func TestNameRejects(t *testing.T) {
	for in, want := range map[string]string{
		"":                      "タスク名が空です",
		"   ":                   "タスク名が空です",
		"a\nb":                  "タスク名に改行などの制御文字は使えません",
		".hidden":               "タスク名は「.」で始められません",
		"../etc":                "タスク名は「.」で始められません",
		"!!!":                   "タスク名に文字か数字を入れてください",
		strings.Repeat("あ", 86): "タスク名が長すぎます（日本語でおよそ 80 文字まで）",
	} {
		_, err := task.NewName(in)
		if !errors.Is(err, domain.ErrValidation) || !strings.HasSuffix(err.Error(), ": "+want) {
			t.Errorf("NewName(%q): err = %v, want ErrValidation %q", in, err, want)
		}
	}
	// 255 バイトちょうどは通る
	if _, err := task.NewName(strings.Repeat("あ", 85)); err != nil {
		t.Errorf("85 文字: %v", err)
	}
}
