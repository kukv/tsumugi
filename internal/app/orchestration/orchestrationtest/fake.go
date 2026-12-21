// Package orchestrationtest は app/orchestration のテスト用のフェイク。呼び出しの記録(Log)と Sessions の値は mutex で守る。
// Spawner の Agent と Err はテストの準備で入れるだけで、呼び出しと並べて書き換えない。
// Tasks は tasktest.Repository を使う。
package orchestrationtest

import (
	"context"
	"slices"
	"sync"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// Call は Spawner と Sessions への 1 回の呼び出し。呼ばれた順を見るため、両方で 1 つの列に積む。
type Call struct {
	Method string // "Spawn" / "Deliver" / "Send"
	Task   task.ID
	Ref    string
	Agent  agent.ID
	Event  timeline.Event
	Text   string
}

// Log は Spawner と Sessions が共有する呼び出しの記録。
type Log struct {
	mu    sync.Mutex
	calls []Call
}

func (l *Log) add(c Call) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.calls = append(l.calls, c)
}

// Calls は呼び出しを呼ばれた順に返す。
func (l *Log) Calls() []Call {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.calls)
}

// Methods は呼び出しのメソッド名を呼ばれた順に返す。
func (l *Log) Methods() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	names := make([]string, len(l.calls))
	for i, c := range l.calls {
		names[i] = c.Method
	}
	return names
}

// Spawner は orchestration.Spawner のフェイク。Agent を返すか、Err を返す。
type Spawner struct {
	Log   *Log
	Agent agent.Agent
	Err   error
}

func (s *Spawner) Spawn(_ context.Context, id task.ID, ref string) (agent.Agent, error) {
	s.Log.add(Call{Method: "Spawn", Task: id, Ref: ref})
	if s.Err != nil {
		return agent.Agent{}, s.Err
	}
	return s.Agent, nil
}

// Sessions は orchestration.Sessions のフェイク。DeliverErr / SendErr を返し、Statuses の状態を返す(なければ stopped)。
type Sessions struct {
	Log *Log

	mu         sync.Mutex
	DeliverErr error
	SendErr    error
	Statuses   map[agent.ID]agent.Status
}

func (s *Sessions) Deliver(_ context.Context, id agent.ID, ev timeline.Event) error {
	s.Log.add(Call{Method: "Deliver", Agent: id, Event: ev})
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.DeliverErr
}

func (s *Sessions) Send(_ context.Context, id agent.ID, text string) error {
	s.Log.add(Call{Method: "Send", Agent: id, Text: text})
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.SendErr
}

func (s *Sessions) Status(id agent.ID) agent.Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st, ok := s.Statuses[id]; ok {
		return st
	}
	return agent.StatusStopped
}
