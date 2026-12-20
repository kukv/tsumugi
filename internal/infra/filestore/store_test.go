package filestore_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/domain/task"
)

func TestTaskRoundTrip(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	want := newTask(t)
	if err := open(t, dir).Tasks().Save(ctx, want); err != nil {
		t.Fatal(err)
	}
	got, err := open(t, dir).Tasks().Find(ctx, want.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	if _, ok := got.Agents[0].Session(); !ok {
		t.Fatal("セッション ID が消えた")
	}
	byAgent, err := open(t, dir).Tasks().FindByAgent(ctx, want.Agents[0].ID)
	if err != nil || byAgent.ID != want.ID {
		t.Fatalf("FindByAgent = %v, %v", byAgent.ID, err)
	}
}

func TestFindMissingIsNotFound(t *testing.T) {
	ctx := context.Background()
	s := open(t, abs(t, t.TempDir()))
	if _, err := s.Workspaces().Find(ctx, wsName(t, "none")); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("Workspaces.Find: %v", err)
	}
	if _, err := s.Tasks().Find(ctx, task.NewID()); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("Tasks.Find: %v", err)
	}
	if _, err := s.Tasks().FindByAgent(ctx, agent.NewID()); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("Tasks.FindByAgent: %v", err)
	}
}

func TestTaskDelete(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	tk := newTask(t)
	s := open(t, dir)
	if err := s.Tasks().Save(ctx, tk); err != nil {
		t.Fatal(err)
	}
	if err := s.Tasks().Delete(ctx, tk.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := open(t, dir).Tasks().Find(ctx, tk.ID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("消えていない: %v", err)
	}
	list, err := s.Tasks().List(ctx)
	if err != nil || list == nil || len(list) != 0 {
		t.Fatalf("List = %v, %v", list, err)
	}
}

func TestWorkspaceRoundTrip(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	want := newWorkspace(t)
	if err := open(t, dir).Workspaces().Save(ctx, want); err != nil {
		t.Fatal(err)
	}
	got, err := open(t, dir).Workspaces().Find(ctx, want.Name)
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestSettingsDefault(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	got, err := open(t, dir).Settings().Load(ctx)
	if err != nil || got != settings.Default() {
		t.Fatalf("Load = %+v, %v", got, err)
	}
	cmd, err := settings.NewTerminalCommand("open -a iTerm {script}")
	if err != nil {
		t.Fatal(err)
	}
	if err := open(t, dir).Settings().Save(ctx, settings.Settings{Terminal: cmd}); err != nil {
		t.Fatal(err)
	}
	got, err = open(t, dir).Settings().Load(ctx)
	if err != nil || got.Terminal != cmd {
		t.Fatalf("Load = %+v, %v", got, err)
	}
}

func TestImported(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	s := open(t, dir)
	if done, err := s.Workspaces().Imported(ctx); err != nil || done {
		t.Fatalf("Imported = %v, %v", done, err)
	}
	if err := s.Workspaces().MarkImported(ctx); err != nil {
		t.Fatal(err)
	}
	if done, err := open(t, dir).Workspaces().Imported(ctx); err != nil || !done {
		t.Fatalf("Imported = %v, %v", done, err)
	}
}

func TestSaveIsAtomic(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := open(t, abs(t, dir))
	if err := s.Tasks().Save(ctx, newTask(t)); err != nil {
		t.Fatal(err)
	}
	if err := s.Workspaces().Save(ctx, newWorkspace(t)); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Name() != "state.json" && e.Name() != "events" {
			t.Errorf("余計なファイルが残った: %s", e.Name())
		}
	}
}

func TestCorruptRowIsNotNotFound(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	tk := newTask(t)
	if err := open(t, abs(t, dir)).Tasks().Save(ctx, tk); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(dir, "state.json")
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	broken := strings.Replace(string(b), `"fix/x"`, `"a..b"`, 1)
	if broken == string(b) {
		t.Fatal("書き換えられなかった")
	}
	if err := os.WriteFile(p, []byte(broken), 0o600); err != nil {
		t.Fatal(err)
	}
	s := open(t, abs(t, dir))
	_, err = s.Tasks().Find(ctx, tk.ID)
	if err == nil || errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("壊れた行が ErrNotFound になった: %v", err)
	}
	if _, err := s.Tasks().List(ctx); err == nil {
		t.Fatal("List が壊れた行を通した")
	}
}
