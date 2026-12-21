package timeline_test

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/timeline"
)

var t0 = time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)

func neverLive(string) bool { return false }

func TestBuildGroupsWork(t *testing.T) {
	events := []timeline.Event{
		{Kind: timeline.KindToolUse, At: t0, ToolUseID: "A", ToolName: "Read", Input: json.RawMessage(`{"a":1}`)},
		{Kind: timeline.KindToolUse, At: t0.Add(time.Second), ToolUseID: "B", ToolName: "Bash"},
		{Kind: timeline.KindToolResult, At: t0.Add(2 * time.Second), ToolUseID: "B", Output: "out-B"},
		{Kind: timeline.KindToolResult, At: t0.Add(3 * time.Second), ToolUseID: "A", Output: "out-A", IsError: true},
	}
	items := timeline.Build(events, neverLive)
	if len(items) != 1 || !items[0].Kind.IsWork() {
		t.Fatalf("work が 1 つのはず: %+v", items)
	}
	tools := items[0].Tools
	if len(tools) != 2 || tools[0].ID != "A" || tools[1].ID != "B" {
		t.Fatalf("Tools は [A, B] のはず: %+v", tools)
	}
	if !tools[0].Done || tools[0].Output != "out-A" || !tools[0].IsError {
		t.Errorf("A の結果が合わない: %+v", tools[0])
	}
	if !tools[1].Done || tools[1].Output != "out-B" || tools[1].IsError {
		t.Errorf("B の結果が合わない: %+v", tools[1])
	}
	if !items[0].At.Equal(t0) {
		t.Errorf("At は最初の tool_use のはず: %v", items[0].At)
	}
}

func TestBuildDropsOrphanResult(t *testing.T) {
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindToolUse, ToolUseID: "A"},
		{Kind: timeline.KindToolResult, ToolUseID: "X", Output: "?"},
	}, neverLive)
	if len(items) != 1 || len(items[0].Tools) != 1 || items[0].Tools[0].Done {
		t.Fatalf("対応のない結果は捨て、A は未完了のまま: %+v", items)
	}
}

func TestBuildMessageSplitsWork(t *testing.T) {
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindToolUse, ToolUseID: "A"},
		{Kind: timeline.KindMessage, Role: timeline.RoleAssistant, Text: "hi"},
		{Kind: timeline.KindToolUse, ToolUseID: "B"},
	}, neverLive)
	if len(items) != 3 || !items[0].Kind.IsWork() || !items[1].Kind.IsMessage() || !items[2].Kind.IsWork() {
		t.Fatalf("work, message, work のはず: %+v", items)
	}
	if !items[1].Role.IsAssistant() || items[1].Text != "hi" {
		t.Errorf("message の中身が合わない: %+v", items[1])
	}
}

func TestBuildPermissionStatus(t *testing.T) {
	req := func(id string) timeline.Event {
		return timeline.Event{Kind: timeline.KindPermission, RequestID: id, ToolName: "Bash", Input: json.RawMessage(`{}`)}
	}
	events := []timeline.Event{
		req("r1"),
		{Kind: timeline.KindPermissionResolved, RequestID: "r1", Outcome: timeline.OutcomeAllow},
		req("r2"),
		req("r3"),
		{Kind: timeline.KindPermissionResolved, RequestID: "r4", Outcome: timeline.OutcomeDeny},
		req("r4"), // 解決はこの前にあるので対象外
	}
	live := func(id string) bool { return id == "r2" }
	items := timeline.Build(events, live)
	if len(items) != 4 {
		t.Fatalf("permission が 4 つのはず: %+v", items)
	}
	if !items[0].Permission.IsAllowed() {
		t.Errorf("r1 は allow: %v", items[0].Permission)
	}
	if !items[1].Permission.IsPending() {
		t.Errorf("r2 は pending: %v", items[1].Permission)
	}
	if !items[2].Permission.IsExpired() {
		t.Errorf("r3 は expired: %v", items[2].Permission)
	}
	if !items[3].Permission.IsExpired() {
		t.Errorf("r4 は前の resolved を見ず expired: %v", items[3].Permission)
	}
	if items[0].ToolName != "Bash" || items[0].RequestID != "r1" {
		t.Errorf("permission の中身が合わない: %+v", items[0])
	}
}

func TestBuildResolvedDeny(t *testing.T) {
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindPermission, RequestID: "r"},
		{Kind: timeline.KindPermissionResolved, RequestID: "r", Outcome: timeline.OutcomeDeny},
	}, func(string) bool { return true })
	if len(items) != 1 || !items[0].Permission.IsDenied() {
		t.Fatalf("resolved が live より優先され deny: %+v", items)
	}
}

func TestBuildTurnEnd(t *testing.T) {
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindSession, SessionID: "s"},
		{Kind: timeline.KindTurnEnd, Text: "ok"},
		{Kind: timeline.KindTurnEnd, Text: "boom", IsError: true},
		{Kind: timeline.KindError, Text: "bad"},
	}, neverLive)
	if len(items) != 2 || !items[0].Kind.IsError() || items[0].Text != "boom" || !items[1].Kind.IsError() || items[1].Text != "bad" {
		t.Fatalf("error が 2 つのはず: %+v", items)
	}
}

func TestBuildEmptyIsNonNil(t *testing.T) {
	if items := timeline.Build(nil, neverLive); items == nil || len(items) != 0 {
		t.Fatalf("空でも nil にしない: %#v", items)
	}
	items := timeline.Build([]timeline.Event{{Kind: timeline.KindToolUse, ToolUseID: "A"}}, neverLive)
	if items[0].Tools == nil {
		t.Fatal("Tools は nil にしない")
	}
}

func TestParseKind(t *testing.T) {
	if k, err := timeline.ParseKind("tool_use"); err != nil || !k.IsToolUse() {
		t.Errorf("tool_use: %v %v", k, err)
	}
	if _, err := timeline.ParseKind("nope"); err == nil {
		t.Error("不正な kind はエラー")
	}
}

func TestBuildResultAttachesToClosedWork(t *testing.T) {
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindToolUse, ToolUseID: "A"},
		{Kind: timeline.KindPermission, RequestID: "r"},
		{Kind: timeline.KindPermissionResolved, RequestID: "r", Outcome: timeline.OutcomeAllow},
		{Kind: timeline.KindToolResult, ToolUseID: "A", Output: "out-A"},
	}, neverLive)
	if len(items) != 2 || !items[0].Kind.IsWork() || !items[1].Kind.IsPermission() {
		t.Fatalf("[work, permission] のはず: %+v", items)
	}
	if a := items[0].Tools[0]; !a.Done || a.Output != "out-A" {
		t.Errorf("閉じた work の A に結果が付くはず: %+v", a)
	}
}

// askInput は手動の確認で届いた AskUserQuestion の入力と同じ形。
const askInput = `{"questions":[{"question":"push してよいですか？","header":"push と PR","multiSelect":false,"options":[{"label":"push する","description":"origin に送る"},{"label":"やめる","description":"手元に残す"}]}]}`

func TestBuildQuestion(t *testing.T) {
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindPermission, At: t0, RequestID: "q1", ToolName: "AskUserQuestion", Input: json.RawMessage(askInput)},
	}, func(string) bool { return true })
	if len(items) != 1 || !items[0].Kind.IsQuestion() || !items[0].Permission.IsPending() || items[0].RequestID != "q1" {
		t.Fatalf("返事待ちの question のはず: %+v", items)
	}
	want := []timeline.Question{{
		Text:        "push してよいですか？",
		Header:      "push と PR",
		MultiSelect: false,
		Options:     []timeline.Option{{Label: "push する", Description: "origin に送る"}, {Label: "やめる", Description: "手元に残す"}},
	}}
	if !reflect.DeepEqual(items[0].Questions, want) {
		t.Errorf("questions = %+v, want %+v", items[0].Questions, want)
	}
	if len(items[0].Answers) != 0 {
		t.Errorf("答える前は answers が空: %+v", items[0].Answers)
	}
}

func TestBuildQuestionAnswered(t *testing.T) {
	answers := map[string]string{"push してよいですか？": "push する"}
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindPermission, RequestID: "q1", ToolName: "AskUserQuestion", Input: json.RawMessage(askInput)},
		{Kind: timeline.KindPermissionResolved, RequestID: "q1", Outcome: timeline.OutcomeAllow, Answers: answers},
	}, neverLive)
	if len(items) != 1 || !items[0].Kind.IsQuestion() || !items[0].Permission.IsAllowed() {
		t.Fatalf("答えた question のはず: %+v", items)
	}
	if !reflect.DeepEqual(items[0].Answers, answers) {
		t.Errorf("answers = %+v, want %+v", items[0].Answers, answers)
	}
}

func TestBuildQuestionUnparseableFallsBack(t *testing.T) {
	for name, input := range map[string]string{
		"questions が無い":   `{}`,
		"questions が空":    `{"questions":[]}`,
		"questions の型が違う": `{"questions":"push?"}`,
		"質問の文が空":          `{"questions":[{"question":"","options":[]}]}`,
		"JSON でない":        `not json`,
		"同じ文の質問が 2 つ":     `{"questions":[{"question":"色は？","options":[]},{"question":"色は？","options":[]}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			items := timeline.Build([]timeline.Event{
				{Kind: timeline.KindPermission, RequestID: "q1", ToolName: "AskUserQuestion", Input: json.RawMessage(input)},
			}, neverLive)
			if len(items) != 1 || !items[0].Kind.IsPermission() || items[0].ToolName != "AskUserQuestion" {
				t.Fatalf("読めない入力は permission に戻す: %+v", items)
			}
		})
	}
	// ほかの道具は同じ形の入力でも permission
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindPermission, RequestID: "r1", ToolName: "Bash", Input: json.RawMessage(askInput)},
	}, neverLive)
	if !items[0].Kind.IsPermission() {
		t.Fatalf("Bash は permission: %+v", items)
	}
}

func TestIsOutgoing(t *testing.T) {
	tests := []struct {
		name string
		item timeline.Item
		want bool
	}{
		{"利用者", timeline.Item{Kind: timeline.ItemMessage, Role: timeline.RoleUser}, true},
		{"オーケストレーター", timeline.Item{Kind: timeline.ItemMessage, Role: timeline.RoleUser, From: timeline.FromOrchestrator}, true},
		{"エージェントからの報告", timeline.Item{Kind: timeline.ItemMessage, Role: timeline.RoleUser, From: "br-cluster"}, false},
		{"assistant", timeline.Item{Kind: timeline.ItemMessage, Role: timeline.RoleAssistant}, false},
		{"message でない", timeline.Item{Kind: timeline.ItemWork, Role: timeline.RoleUser}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.item.IsOutgoing(); got != tt.want {
				t.Errorf("IsOutgoing() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestBuildCopiesFromAndTo(t *testing.T) {
	items := timeline.Build([]timeline.Event{
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: "br-cluster", To: "x", Text: "a"},
	}, neverLive)
	if len(items) != 1 || items[0].From != "br-cluster" || items[0].To != "x" {
		t.Fatalf("From と To が写るはず: %+v", items)
	}
}

func TestBuildTurnsWsMsgIntoMessage(t *testing.T) {
	events := []timeline.Event{
		{Kind: timeline.KindToolUse, At: t0, ToolUseID: "A", ToolName: "Read"},
		{Kind: timeline.KindToolUse, At: t0.Add(time.Second), ToolUseID: "W", ToolName: timeline.ToolWsMsg, Input: json.RawMessage(`{"to":"orchestrator","text":"終わりました"}`)},
		{Kind: timeline.KindToolResult, At: t0.Add(2 * time.Second), ToolUseID: "W", Output: "ok"},
		{Kind: timeline.KindToolUse, At: t0.Add(3 * time.Second), ToolUseID: "B", ToolName: "Bash"},
	}
	items := timeline.Build(events, neverLive)
	if len(items) != 3 || !items[0].Kind.IsWork() || !items[1].Kind.IsMessage() || !items[2].Kind.IsWork() {
		t.Fatalf("work, message, work のはず: %+v", items)
	}
	m := items[1]
	if !m.Role.IsAssistant() || m.To != "orchestrator" || m.Text != "終わりました" || m.From != "" || !m.At.Equal(t0.Add(time.Second)) {
		t.Errorf("message の中身が合わない: %+v", m)
	}
	for _, it := range items {
		for _, tool := range it.Tools {
			if tool.ID == "W" {
				t.Errorf("ws_msg は作業に入らないはず: %+v", it)
			}
		}
	}
}

// 送れなかった ws_msg(アプリが断った、ソケットに届かなかった)は、送った文のまま、送れなかった理由を付ける。
func TestBuildMarksFailedWsMsg(t *testing.T) {
	msg := func(id, text string) timeline.Event {
		return timeline.Event{Kind: timeline.KindToolUse, At: t0, ToolUseID: id, ToolName: timeline.ToolWsMsg, Input: json.RawMessage(`{"to":"zitadel-tf","text":"` + text + `"}`)}
	}
	items := timeline.Build([]timeline.Event{
		msg("A", "一つ目"),
		msg("B", "二つ目"),
		msg("C", "三つ目"),
		msg("D", "四つ目"),
		{Kind: timeline.KindToolResult, ToolUseID: "B", Output: "いまの状態ではできません: エージェントへは送れません", IsError: true},
		{Kind: timeline.KindToolResult, ToolUseID: "A", Output: "zitadel-tf に送りました"},
		{Kind: timeline.KindToolResult, ToolUseID: "C", IsError: true},
	}, neverLive)
	if len(items) != 4 {
		t.Fatalf("message が 4 つのはず: %+v", items)
	}
	for i, want := range []string{"", "いまの状態ではできません: エージェントへは送れません", "理由は分かりません", ""} {
		it := items[i]
		if !it.Kind.IsMessage() || it.Failure != want || it.Failed() != (want != "") {
			t.Errorf("items[%d] = %+v, want Failure %q", i, it, want)
		}
	}
}

func TestBuildKeepsUnreadableWsMsgAsWork(t *testing.T) {
	for name, input := range map[string]string{
		"壊れた JSON": `{`,
		"to が無い":   `{"text":"a"}`,
		"text が空":  `{"to":"orchestrator","text":""}`,
		"入力が無い":    ``,
	} {
		t.Run(name, func(t *testing.T) {
			items := timeline.Build([]timeline.Event{
				{Kind: timeline.KindToolUse, ToolUseID: "W", ToolName: timeline.ToolWsMsg, Input: json.RawMessage(input)},
				{Kind: timeline.KindToolResult, ToolUseID: "W", Output: "ng", IsError: true},
			}, neverLive)
			if len(items) != 1 || !items[0].Kind.IsWork() || len(items[0].Tools) != 1 || !items[0].Tools[0].Done {
				t.Fatalf("作業のままのはず: %+v", items)
			}
		})
	}
}

func TestToolLabel(t *testing.T) {
	for name, want := range map[string]string{
		timeline.ToolWsSpawn:            "エージェントを作る",
		timeline.ToolWsLs:               "エージェントの一覧",
		timeline.ToolWsMsg:              "メッセージを送る",
		"Bash":                          "Bash",
		"mcp__plugin_other_x__ws_spawn": "mcp__plugin_other_x__ws_spawn",
	} {
		if got := (timeline.Tool{Name: name}).Label(); got != want {
			t.Errorf("Label(%q) = %q, want %q", name, got, want)
		}
	}
}
