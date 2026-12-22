package filestore_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

func TestTimelineRoundTrip(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	id := agent.NewID()
	at := time.Date(2026, 12, 20, 1, 2, 3, 456, time.UTC)
	want := []timeline.Event{
		{Kind: timeline.KindSession, At: at, SessionID: "s1"},
		{Kind: timeline.KindMessage, At: at, Role: timeline.RoleUser, Text: "やって"},
		{Kind: timeline.KindToolUse, At: at, ToolUseID: "tu1", ToolName: "Bash", Input: json.RawMessage(`{"command":"ls"}`)},
		{Kind: timeline.KindToolResult, At: at, ToolUseID: "tu1", Output: "ok", IsError: true},
		{Kind: timeline.KindPermission, At: at, RequestID: "r1", ToolName: "Bash", Input: json.RawMessage(`{"command":"rm"}`)},
		{Kind: timeline.KindPermissionResolved, At: at, RequestID: "r1", Outcome: timeline.OutcomeDeny},
		{Kind: timeline.KindPermission, At: at, RequestID: "q1", ToolName: "AskUserQuestion", Input: json.RawMessage(`{"questions":[]}`)},
		{Kind: timeline.KindPermissionResolved, At: at, RequestID: "q1", Outcome: timeline.OutcomeAllow, Answers: map[string]string{"色は？": "青"}},
		{Kind: timeline.KindTurnEnd, At: at, Text: "done", SessionID: "s1", IsError: true},
		{Kind: timeline.KindError, At: at, Text: "boom"},
	}
	s := open(t, dir)
	for _, ev := range want {
		if err := s.Timeline().Append(ctx, id, ev); err != nil {
			t.Fatal(err)
		}
	}
	got, err := open(t, dir).Timeline().List(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
	if err := s.Timeline().Delete(ctx, id); err != nil {
		t.Fatal(err)
	}
	if err := s.Timeline().Delete(ctx, id); err != nil {
		t.Fatalf("ファイルがなくても nil: %v", err)
	}
	after, err := s.Timeline().List(ctx, id)
	if err != nil || after == nil || len(after) != 0 {
		t.Fatalf("List = %v, %v", after, err)
	}
}

func eventsFile(dir string, id agent.ID) string {
	return filepath.Join(dir, "events", id.String()+".jsonl")
}

func writeTruncated(t *testing.T, dir string, id agent.ID) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, "events"), 0o750); err != nil {
		t.Fatal(err)
	}
	// 1 行目は完全、2 行目は途中で切れている。
	content := `{"kind":"error","at":"2026-12-20T00:00:00Z","text":"first"}` + "\n" + `{"kind":"mess`
	if err := os.WriteFile(eventsFile(dir, id), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestTimelineIgnoresTruncatedLastLine(t *testing.T) {
	dir := t.TempDir()
	id := agent.NewID()
	writeTruncated(t, dir, id)
	got, err := open(t, abs(t, dir)).Timeline().List(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Text != "first" {
		t.Fatalf("got %+v", got)
	}
}

func TestAppendAfterTruncatedTailKeepsNewEvent(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	id := agent.NewID()
	writeTruncated(t, dir, id)
	s := open(t, abs(t, dir))
	if err := s.Timeline().Append(ctx, id, timeline.Event{Kind: timeline.KindError, At: time.Now().UTC(), Text: "second"}); err != nil {
		t.Fatal(err)
	}
	got, err := s.Timeline().List(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[1].Text != "second" {
		t.Fatalf("got %+v", got)
	}
}

func TestEventFromToRoundTrip(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	id := agent.NewID()
	at := time.Date(2026, 12, 21, 1, 2, 3, 0, time.UTC)
	want := []timeline.Event{
		{Kind: timeline.KindMessage, At: at, Role: timeline.RoleUser, Text: "進めて", From: timeline.FromOrchestrator},
		{Kind: timeline.KindMessage, At: at, Role: timeline.RoleUser, Text: "見て", To: "br-cluster"},
	}
	s := open(t, dir)
	for _, ev := range want {
		if err := s.Timeline().Append(ctx, id, ev); err != nil {
			t.Fatal(err)
		}
	}
	got, err := open(t, dir).Timeline().List(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

// アプリからの知らせ(送り手 timeline.FromApp)は、読み直しても送り手がそのまま戻る(画面と CLI に流す形がこれで決まる)。
func TestTimelineKeepsAppSender(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	id := agent.NewID()
	want := []timeline.Event{{Kind: timeline.KindMessage, At: time.Date(2026, 12, 21, 1, 2, 3, 0, time.UTC), Role: timeline.RoleUser, From: timeline.FromApp, Text: "引き継ぎ"}}
	if err := open(t, dir).Timeline().Append(ctx, id, want[0]); err != nil {
		t.Fatal(err)
	}
	got, err := open(t, dir).Timeline().List(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}
