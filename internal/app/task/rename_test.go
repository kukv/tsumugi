package task_test

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/app"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// publishFunc は発行の時点の状態を確かめるための app.Publisher。
type publishFunc func(app.Event)

func (f publishFunc) Publish(e app.Event) { f(e) }

func TestRename(t *testing.T) {
	e := newEnv(t)
	tk := createdTask(t, e)
	title := must(task.NewTitle("ログインの修正"))
	var events []app.Event
	var savedAtPublish task.Title
	e.deps.Publisher = publishFunc(func(ev app.Event) {
		events = append(events, ev)
		savedAtPublish = must(e.tasks.Find(context.Background(), tk.ID)).Title
	})

	if err := apptask.NewService(e.deps).Rename(context.Background(), tk.ID, title); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(events, []app.Event{app.TaskChanged{Task: tk.ID}}) {
		t.Errorf("events = %v", events)
	}
	if savedAtPublish != title {
		t.Errorf("発行した時点の表示名 = %q", savedAtPublish)
	}
}

func TestRenameUnknownTask(t *testing.T) {
	e := newEnv(t)
	err := e.svc.Rename(context.Background(), task.NewID(), must(task.NewTitle("x")))
	if !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("err = %v, want ErrNotFound", err)
	}
	if got := e.pub.Events(); len(got) != 0 {
		t.Errorf("events = %v", got)
	}
}
