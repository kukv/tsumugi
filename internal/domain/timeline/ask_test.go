package timeline_test

import (
	"encoding/json"
	"testing"

	"github.com/kukv/tsumugi/internal/domain/timeline"
)

func TestAskText(t *testing.T) {
	tests := map[string]struct {
		tool  string
		input string
		want  string
	}{
		"許可確認":          {"Bash", `{"command":"git push"}`, "Bash の実行の許可を求めています"},
		"質問は 1 つ目の文を出す": {"AskUserQuestion", twoQuestions, "質問があります: 色は？"},
		"読めない質問":        {"AskUserQuestion", `{"questions":[]}`, "AskUserQuestion の実行の許可を求めています"},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			ev := timeline.Event{Kind: timeline.KindPermission, RequestID: "r1", ToolName: tt.tool, Input: json.RawMessage(tt.input)}
			if got := ev.AskText(); got != tt.want {
				t.Fatalf("got %q, want %q", got, tt.want)
			}
		})
	}
}
