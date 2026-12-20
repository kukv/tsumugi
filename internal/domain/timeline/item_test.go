package timeline_test

import (
	"encoding/json"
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
