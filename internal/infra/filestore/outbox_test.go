package filestore_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

func TestOutboxSurvivesReopen(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	id := agent.NewID()
	at := time.Date(2026, 12, 21, 1, 2, 3, 0, time.UTC)
	want := []timeline.Event{
		{Kind: timeline.KindMessage, At: at, Role: timeline.RoleUser, Text: "一つ目", From: timeline.FromOrchestrator},
		{Kind: timeline.KindMessage, At: at.Add(time.Second), Role: timeline.RoleUser, Text: "二つ目", To: "br-cluster"},
	}
	s := open(t, dir)
	for _, ev := range want {
		if err := s.Outbox().Push(ctx, id, ev); err != nil {
			t.Fatal(err)
		}
	}
	s = open(t, dir)
	got, err := s.Outbox().List(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
	if err := s.Outbox().Drop(ctx, id, 1); err != nil {
		t.Fatal(err)
	}
	got, err = open(t, dir).Outbox().List(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want[1:]) {
		t.Fatalf("Drop(1) のあと got %+v", got)
	}
}

func TestOutboxEmptyAndDelete(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	s := open(t, dir)
	id := agent.NewID()
	other := agent.NewID()
	got, err := s.Outbox().List(ctx, id)
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("溜まっていない List = %v, %v", got, err)
	}
	ev := timeline.Event{Kind: timeline.KindMessage, At: time.Now().UTC(), Role: timeline.RoleUser, Text: "x"}
	for _, a := range []agent.ID{id, id, other} {
		if err := s.Outbox().Push(ctx, a, ev); err != nil {
			t.Fatal(err)
		}
	}
	// 溜まっている数より多く Drop しても空になるだけ
	if err := s.Outbox().Drop(ctx, id, 5); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Outbox().List(ctx, id); err != nil || len(got) != 0 {
		t.Fatalf("Drop(5) のあと List = %v, %v", got, err)
	}
	if err := s.Outbox().Delete(ctx, other); err != nil {
		t.Fatal(err)
	}
	if err := s.Outbox().Delete(ctx, other); err != nil {
		t.Fatalf("溜まっていなくても nil: %v", err)
	}
	if got, err := open(t, dir).Outbox().List(ctx, other); err != nil || len(got) != 0 {
		t.Fatalf("Delete のあと List = %v, %v", got, err)
	}
}

// 溜めたアプリからの知らせ(送り手 timeline.FromApp)は、読み直しても送り手がそのまま戻る(次に起動したとき「［tsumugi アプリより］」で流すため)。
func TestOutboxKeepsAppSender(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	id := agent.NewID()
	want := []timeline.Event{{Kind: timeline.KindMessage, At: time.Date(2026, 12, 21, 1, 2, 3, 0, time.UTC), Role: timeline.RoleUser, From: timeline.FromApp, Text: "知らせ"}}
	if err := open(t, dir).Outbox().Push(ctx, id, want[0]); err != nil {
		t.Fatal(err)
	}
	got, err := open(t, dir).Outbox().List(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestOutboxPrepend(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	id := agent.NewID()
	ev := func(text string) timeline.Event {
		return timeline.Event{Kind: timeline.KindMessage, At: time.Date(2026, 12, 21, 1, 2, 3, 0, time.UTC), Role: timeline.RoleUser, Text: text}
	}
	s := open(t, dir)
	if err := s.Outbox().Push(ctx, id, ev("三")); err != nil {
		t.Fatal(err)
	}
	if err := s.Outbox().Prepend(ctx, id, []timeline.Event{ev("一"), ev("二")}); err != nil {
		t.Fatal(err)
	}
	got, err := open(t, dir).Outbox().List(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if want := []timeline.Event{ev("一"), ev("二"), ev("三")}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}
