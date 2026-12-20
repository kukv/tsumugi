package store

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/adapter"
)

func TestUpdatePersistsAcrossOpen(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	err = s.Update(func(st *State) error {
		st.Workspaces = append(st.Workspaces, Workspace{Name: "w", Dir: "/d", Repos: []string{"github.com/a/b"}})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s2, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	got := s2.Snapshot().Workspaces
	if len(got) != 1 || got[0].Name != "w" || got[0].Repos[0] != "github.com/a/b" {
		t.Fatalf("got %+v", got)
	}
}

func TestUpdateErrorDoesNotSave(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	if err := s.Update(func(st *State) error { st.Imported = true; return nil }); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(filepath.Join(dir, "state.json"))
	err := s.Update(func(st *State) error {
		st.Workspaces = append(st.Workspaces, Workspace{Name: "x"})
		return os.ErrInvalid
	})
	if err == nil {
		t.Fatal("expected error")
	}
	after, _ := os.ReadFile(filepath.Join(dir, "state.json"))
	if string(before) != string(after) {
		t.Fatalf("state.json changed")
	}
	if len(s.Snapshot().Workspaces) != 0 {
		t.Fatal("in-memory state mutated on error")
	}
}

func TestSaveIsAtomic(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	if err := s.Update(func(st *State) error { st.Imported = true; return nil }); err != nil {
		t.Fatal(err)
	}
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		if e.Name() != "state.json" {
			t.Fatalf("leftover file %s", e.Name())
		}
	}
}

func mkEvents() []adapter.Event {
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	return []adapter.Event{
		{Kind: adapter.KindSession, At: at, SessionID: "s1"},
		{Kind: adapter.KindMessage, At: at, Role: "user", Text: "hi\nthere"},
		{Kind: adapter.KindTurnEnd, At: at, SessionID: "s1", IsError: true},
	}
}

func TestEventsRoundTrip(t *testing.T) {
	s, _ := Open(t.TempDir())
	want := mkEvents()
	for _, ev := range want {
		if err := s.AppendEvent("a1", ev); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.Events("a1")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 {
		t.Fatalf("len=%d", len(got))
	}
	for i := range want {
		if got[i].Kind != want[i].Kind || !got[i].At.Equal(want[i].At) || got[i].Text != want[i].Text || got[i].IsError != want[i].IsError {
			t.Fatalf("mismatch %d: %+v vs %+v", i, got[i], want[i])
		}
	}
}

func TestEventsIgnoresTruncatedLastLine(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	evs := mkEvents()
	_ = s.AppendEvent("a1", evs[0])
	_ = s.AppendEvent("a1", evs[1])
	f, err := os.OpenFile(filepath.Join(dir, "events", "a1.jsonl"), os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(`{"kind":"mess`); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	got, err := s.Events("a1")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("len=%d", len(got))
	}
}

func TestDeleteEvents(t *testing.T) {
	s, _ := Open(t.TempDir())
	_ = s.AppendEvent("a1", mkEvents()[0])
	if err := s.DeleteEvents("a1"); err != nil {
		t.Fatal(err)
	}
	got, err := s.Events("a1")
	if err != nil || len(got) != 0 {
		t.Fatalf("got=%v err=%v", got, err)
	}
	if err := s.DeleteEvents("nope"); err != nil {
		t.Fatal(err)
	}
}

func TestOpenEmptyDir(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	st := s.Snapshot()
	if st.Version != 1 || len(st.Workspaces) != 0 || len(st.Tasks) != 0 {
		t.Fatalf("%+v", st)
	}
}

func TestAppendAfterTruncatedTailKeepsNewEvent(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	evs := mkEvents()
	_ = s.AppendEvent("a1", evs[0])
	_ = s.AppendEvent("a1", evs[1])
	f, err := os.OpenFile(filepath.Join(dir, "events", "a1.jsonl"), os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(`{"kind":"mess`); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if err := s.AppendEvent("a1", evs[2]); err != nil {
		t.Fatal(err)
	}
	got, err := s.Events("a1")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got[2].Kind != adapter.KindTurnEnd {
		t.Fatalf("got %+v", got)
	}
}
