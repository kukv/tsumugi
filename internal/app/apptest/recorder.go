// Package apptest は app のユースケースのテストで使うフェイクを提供する。
package apptest

import (
	"slices"
	"sync"

	"github.com/kukv/tsumugi/internal/app"
)

// Recorder は app.Publisher のフェイク。受け取ったイベントを順に持つ。複数の goroutine から呼んでよい。
type Recorder struct {
	mu     sync.Mutex
	events []app.Event
}

func (r *Recorder) Publish(e app.Event) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, e)
}

// Events は受け取ったイベントを受け取った順に返す。
func (r *Recorder) Events() []app.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.events)
}
