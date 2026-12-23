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

// 要約には、利用者のほかに、届いた文と、ws_* で送った文も入る。利用者に向けた知らせは入れない。
func TestRecap(t *testing.T) {
	events := []timeline.Event{
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: timeline.FromApp, Text: "引き継ぎ"},
		userMsg("そろえて"),
		{Kind: timeline.KindToolUse, ToolName: timeline.ToolWsSpawn, Input: []byte(`{"repo":"api","instruction":"直して"}`)},
		{Kind: timeline.KindToolUse, ToolName: "Bash", Input: []byte(`{"command":"ls"}`)},
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, To: "api", Text: "写し"},
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: "api", Text: "報告"},
		{Kind: timeline.KindToolUse, ToolName: timeline.ToolWsMsg, Input: []byte(`{"to":"api","text":"続けて"}`)},
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: timeline.FromAppToUser, Text: timeline.SessionRestarted},
		agentMsg("終わりました"),
	}
	want := "【tsumugi アプリ】\n引き継ぎ\n\n【利用者】\nそろえて\n\n【orchestrator → api】\n直して\n\n【利用者 → api】\n写し\n\n" +
		"【api】\n報告\n\n【orchestrator → api】\n続けて\n\n【orchestrator】\n終わりました"
	if got := timeline.Recap(events, "orchestrator"); got != want {
		t.Errorf("Recap() = %q\nwant %q", got, want)
	}
}
