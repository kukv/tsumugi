// Package store はアプリの状態（state.json）とエージェントごとのイベントログを保存する。
package store

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/kukv/tsumugi/internal/adapter"
)

const DefaultTerminalCommand = "open -a Terminal {script}"

type State struct {
	Version    int         `json:"version"`  // 1
	Imported   bool        `json:"imported"` // 初回の取り込みが済んだか
	Settings   Settings    `json:"settings"`
	Workspaces []Workspace `json:"workspaces"`
	Tasks      []Task      `json:"tasks"`
}

type Settings struct {
	TerminalCommand string `json:"terminalCommand"` // 空なら DefaultTerminalCommand
}

type Workspace struct {
	Name, Dir string
	Repos     []string // ghq のフルパス
}

type Task struct {
	ID, Workspace, Name, Dir string
	Solo                     bool
	CreatedAt                time.Time
	Agents                   []Agent
}

type Agent struct {
	ID, Name, Repo, RepoPath, Worktree, Branch, DefaultBranch, CLI, SessionID string
}

type Store struct {
	dir   string
	mu    sync.Mutex
	state State
}

// Open は dir の state.json を読む。なければ空の状態で始める（保存は Update まで行わない）。
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	s := &Store{dir: dir}
	b, err := os.ReadFile(s.statePath())
	switch {
	case errors.Is(err, os.ErrNotExist):
		s.state = State{Version: 1}
	case err != nil:
		return nil, err
	default:
		if err := json.Unmarshal(b, &s.state); err != nil {
			return nil, fmt.Errorf("state.json を読めません: %w", err)
		}
		if s.state.Version == 0 {
			s.state.Version = 1
		}
	}
	return s, nil
}

func (s *Store) statePath() string { return filepath.Join(s.dir, "state.json") }

func (s *Store) eventsPath(agentID string) string {
	return filepath.Join(s.dir, "events", filepath.Base(agentID)+".jsonl")
}

func clone(st State) State {
	b, _ := json.Marshal(st)
	var out State
	_ = json.Unmarshal(b, &out)
	return out
}

// Snapshot は現在の状態の深いコピーを返す。
func (s *Store) Snapshot() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	return clone(s.state)
}

// Update は状態のコピーに fn を適用し、fn が nil を返したときだけ保存して反映する。
func (s *Store) Update(fn func(*State) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := clone(s.state)
	if err := fn(&next); err != nil {
		return err
	}
	if err := s.save(next); err != nil {
		return err
	}
	s.state = next
	return nil
}

func (s *Store) save(st State) error {
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.statePath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.statePath()); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (s *Store) AppendEvent(agentID string, ev adapter.Event) error {
	b, err := json.Marshal(ev)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Join(s.dir, "events"), 0o750); err != nil {
		return err
	}
	f, err := os.OpenFile(s.eventsPath(agentID), os.O_APPEND|os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	// 途中で切れた最終行（末尾が改行でない）の後ろに続けて書くと、新しい行まで壊れる。
	if fi, err := f.Stat(); err == nil && fi.Size() > 0 {
		last := make([]byte, 1)
		if _, err := f.ReadAt(last, fi.Size()-1); err == nil && last[0] != '\n' {
			b = append([]byte{'\n'}, b...)
		}
	}
	if _, err := f.Write(append(b, '\n')); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

// Events はログを順に返す。壊れた行（途中で切れた最終行など）は読み飛ばす。
func (s *Store) Events(agentID string) ([]adapter.Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := os.Open(s.eventsPath(agentID))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	var out []adapter.Event
	r := bufio.NewReader(f)
	for {
		line, err := r.ReadBytes('\n')
		if len(line) > 0 {
			var ev adapter.Event
			if json.Unmarshal(line, &ev) == nil {
				out = append(out, ev)
			}
		}
		if err != nil {
			break
		}
	}
	return out, nil
}

func (s *Store) DeleteEvents(agentID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.Remove(s.eventsPath(agentID)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
