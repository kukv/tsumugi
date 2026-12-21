package timeline_test

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

const twoQuestions = `{"questions":[{"question":"色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":""}]},{"question":"果物は？","header":"果物","multiSelect":true,"options":[{"label":"りんご","description":""}],"extra":1}],"metadata":{"source":"x"}}`

func TestAnsweredInput(t *testing.T) {
	got, err := timeline.AnsweredInput("AskUserQuestion", json.RawMessage(twoQuestions), map[string]string{"色は？": "赤", "果物は？": "りんご, みかん"})
	if err != nil {
		t.Fatal(err)
	}
	// 元の入力(知らない項目も含む)をそのまま残し、answers を足す
	want := `{"answers":{"果物は？":"りんご, みかん","色は？":"赤"},"metadata":{"source":"x"},"questions":[{"question":"色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":""}]},{"question":"果物は？","header":"果物","multiSelect":true,"options":[{"label":"りんご","description":""}],"extra":1}]}`
	if string(got) != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

func TestAnsweredInputRejects(t *testing.T) {
	tests := map[string]struct {
		tool    string
		input   string
		answers map[string]string
	}{
		"答えの無い質問がある":  {"AskUserQuestion", twoQuestions, map[string]string{"色は？": "赤"}},
		"答えが空白だけ":     {"AskUserQuestion", twoQuestions, map[string]string{"色は？": "赤", "果物は？": "  "}},
		"知らない質問への答え":  {"AskUserQuestion", twoQuestions, map[string]string{"色は？": "赤", "果物は？": "りんご", "犬は？": "柴"}},
		"質問ではない道具":    {"Bash", twoQuestions, map[string]string{"色は？": "赤", "果物は？": "りんご"}},
		"質問として読めない入力": {"AskUserQuestion", `{"questions":[]}`, map[string]string{}},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := timeline.AnsweredInput(tt.tool, json.RawMessage(tt.input), tt.answers); !errors.Is(err, domain.ErrValidation) {
				t.Fatalf("err = %v, want ErrValidation", err)
			}
		})
	}
}

func TestDenyMessage(t *testing.T) {
	if got := timeline.DenyMessage("AskUserQuestion"); got != "User declined" {
		t.Errorf("AskUserQuestion: %q", got)
	}
	if got := timeline.DenyMessage("Bash"); got != "利用者が拒否しました" {
		t.Errorf("Bash: %q", got)
	}
}
