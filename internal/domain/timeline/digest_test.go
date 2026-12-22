package timeline_test

import (
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain/timeline"
)

func userMsg(text string) timeline.Event {
	return timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, Text: text}
}

func agentMsg(text string) timeline.Event {
	return timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleAssistant, Text: text}
}

func TestDigest(t *testing.T) {
	events := []timeline.Event{
		userMsg("直して"),
		{Kind: timeline.KindToolUse, ToolName: "Bash"},
		agentMsg("直しました"),
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, To: "x", Text: "写し"},
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: timeline.FromApp, Text: "知らせ"},
		{Kind: timeline.KindError, Text: "失敗"},
	}
	if got, want := timeline.Digest(events, "structure"), "【利用者】\n直して\n\n【structure】\n直しました"; got != want {
		t.Errorf("Digest() = %q, want %q", got, want)
	}
	if got, want := timeline.Digest(nil, "structure"), "（まだ会話はありません）"; got != want {
		t.Errorf("Digest(nil) = %q, want %q", got, want)
	}
}

func TestDigestCapsLength(t *testing.T) {
	t.Run("1 件は 2,000 文字まで", func(t *testing.T) {
		got := timeline.Digest([]timeline.Event{userMsg(strings.Repeat("あ", 3000))}, "a")
		want := "【利用者】\n" + strings.Repeat("あ", 2000) + "…（以下略）"
		if got != want {
			t.Errorf("Digest() の長さ = %d, want %d", len([]rune(got)), len([]rune(want)))
		}
	})
	t.Run("全体は 16,000 文字まで、新しい発言を残す", func(t *testing.T) {
		var events []timeline.Event
		for i := 0; i < 20; i++ {
			events = append(events, userMsg(strings.Repeat("あ", 1500)))
		}
		events = append(events, agentMsg("最後の発言"))
		got := timeline.Digest(events, "a")
		if n := len([]rune(got)); n > 16000 {
			t.Errorf("長さ = %d, want 16000 以下", n)
		}
		if !strings.HasPrefix(got, "（これより前の ") || !strings.Contains(got, " 件は省きました）\n\n【利用者】") {
			t.Errorf("先頭 = %q", string([]rune(got)[:40]))
		}
		if !strings.HasSuffix(got, "【a】\n最後の発言") {
			t.Error("最後の発言が残っていない")
		}
	})
}
