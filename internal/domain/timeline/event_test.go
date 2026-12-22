package timeline_test

import (
	"testing"

	"github.com/kukv/tsumugi/internal/domain/timeline"
)

func TestPrompt(t *testing.T) {
	tests := []struct {
		name string
		ev   timeline.Event
		want string
	}{
		{"利用者の発言", timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, Text: "直して"}, "直して"},
		{"送り手あり", timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: "br-cluster", Text: "終わりました"}, "［br-cluster より］終わりました"},
		{"アプリからの知らせ", timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: timeline.FromApp, Text: "x"}, "［tsumugi アプリより］x"},
		{"宛先あり", timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, To: "br-cluster", Text: "止めて"}, "［利用者 → br-cluster］止めて"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.ev.Prompt(); got != tt.want {
				t.Errorf("Prompt() = %q, want %q", got, tt.want)
			}
		})
	}
}
