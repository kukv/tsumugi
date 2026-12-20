// Package filestore はアプリの状態(state.json)とエージェントごとの記録(events/*.jsonl)をファイルに保存する。
// JSON の形は非公開の xxxRow に閉じ込め、読むときに検証してドメインの型へ戻す。
package filestore

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

const (
	dirPerm  = 0o750
	filePerm = 0o600
)

// stateRow は state.json の最上位。
type stateRow struct {
	Version    int            `json:"version"`
	Imported   bool           `json:"imported"`
	Settings   settingsRow    `json:"settings"`
	Workspaces []workspaceRow `json:"workspaces"`
	Tasks      []taskRow      `json:"tasks"`
}

// Store は state.json と events/ を持つ。読み書きは mutex で直列にする。
type Store struct {
	dir   fspath.Abs
	mu    sync.Mutex
	state stateRow
}

// Open は dir の state.json を読む。なければ空の状態で始める(保存は最初の Save まで行わない)。
func Open(dir fspath.Abs) (*Store, error) {
	if err := os.MkdirAll(dir.String(), dirPerm); err != nil {
		return nil, fmt.Errorf("状態の置き場を作れません: %w", err)
	}
	s := &Store{dir: dir}
	b, err := os.ReadFile(s.statePath().String())
	switch {
	case errors.Is(err, os.ErrNotExist):
		s.state = stateRow{Version: 1}
	case err != nil:
		return nil, fmt.Errorf("state.json を読めません: %w", err)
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

func (s *Store) Workspaces() *WorkspaceRepository { return &WorkspaceRepository{store: s} }
func (s *Store) Tasks() *TaskRepository           { return &TaskRepository{store: s} }
func (s *Store) Settings() *SettingsRepository    { return &SettingsRepository{store: s} }
func (s *Store) Timeline() *TimelineRepository    { return &TimelineRepository{store: s} }

func (s *Store) statePath() fspath.Abs { return s.dir.Join("state.json") }

// update は状態を変える fn を適用し、保存に成功したときだけ反映する。
func (s *Store) update(fn func(*stateRow)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.state
	next.Workspaces = append([]workspaceRow(nil), s.state.Workspaces...)
	next.Tasks = append([]taskRow(nil), s.state.Tasks...)
	fn(&next)
	if err := s.write(next); err != nil {
		return err
	}
	s.state = next
	return nil
}

// view は状態を読む fn を mutex の中で呼ぶ。
func (s *Store) view(fn func(stateRow) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return fn(s.state)
}

// write は一時ファイルに書いてから rename で置き換える。
func (s *Store) write(st stateRow) error {
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	path := s.statePath().String()
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, filePerm); err != nil {
		return fmt.Errorf("state.json を書けません: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("state.json を置き換えられません: %w", err)
	}
	return nil
}
