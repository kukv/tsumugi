// Package filestore はアプリの状態(state.json)、エージェントごとの記録(events/*.jsonl)、
// 最後に取れたコマンドの一覧(commands.json)をファイルに保存する。
// JSON の形は非公開の xxxRow に閉じ込め、読むときに検証してドメインの型へ戻す。
package filestore

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"sync"
	"time"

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
	// Outbox はエージェント ID ごとの、まだ流していないメッセージ(古い順)。
	Outbox map[string][]eventRow `json:"outbox,omitempty"`
}

// Store は state.json と events/ と commands.json を持つ。読み書きは mutex で直列にする。
type Store struct {
	dir   fspath.Abs
	mu    sync.Mutex
	state stateRow
}

// Open は dir の state.json を読む。なければ空の状態で始める(保存は最初の Save まで行わない)。
// 読めないか壊れていれば state.json.broken-<UTC の時刻> に退避して空の状態で始め、利用者に見せる warning を返す
// (Finder から開いた .app はエラーで止まると何も出さずに終わるため)。
// 前の版の state.json は、legacyGhqRoot(分からなければゼロ値)を使って今の版の形に移す(migrate)。
func Open(dir fspath.Abs, legacyGhqRoot fspath.Abs) (s *Store, warning string, err error) {
	if err := os.MkdirAll(dir.String(), dirPerm); err != nil {
		return nil, "", fmt.Errorf("状態の置き場を作れません: %w", err)
	}
	s = &Store{dir: dir, state: stateRow{Version: stateVersion}}
	state, err := readState(s.statePath())
	switch {
	case errors.Is(err, os.ErrNotExist):
		return s, "", nil
	case err != nil:
		aside := s.statePath().String() + ".broken-" + time.Now().UTC().Format("20060102T150405Z")
		if rerr := os.Rename(s.statePath().String(), aside); rerr != nil {
			return nil, "", fmt.Errorf("%w(退避もできません: %v)", err, rerr)
		}
		return s, "保存していた状態を読めなかったため、" + aside + " に退避して空の状態で起動しました", nil
	}
	state, err = s.migrate(state, legacyGhqRoot)
	if err != nil {
		return nil, "", err
	}
	s.state = state
	return s, "", nil
}

// readState は state.json を読む。無ければ os.ErrNotExist を包んだエラーを返す。
func readState(path fspath.Abs) (stateRow, error) {
	b, err := os.ReadFile(path.String())
	if err != nil {
		return stateRow{}, fmt.Errorf("state.json を読めません: %w", err)
	}
	var st stateRow
	if err := json.Unmarshal(b, &st); err != nil {
		return stateRow{}, fmt.Errorf("state.json を読めません: %w", err)
	}
	return st, nil
}

func (s *Store) Workspaces() *WorkspaceRepository { return &WorkspaceRepository{store: s} }
func (s *Store) Tasks() *TaskRepository           { return &TaskRepository{store: s} }
func (s *Store) Settings() *SettingsRepository    { return &SettingsRepository{store: s} }
func (s *Store) Timeline() *TimelineRepository    { return &TimelineRepository{store: s} }
func (s *Store) Outbox() *OutboxRepository        { return &OutboxRepository{store: s} }
func (s *Store) Commands() *CommandsRepository    { return &CommandsRepository{store: s} }

func (s *Store) statePath() fspath.Abs { return s.dir.Join("state.json") }

// update は状態を変える fn を適用し、保存に成功したときだけ反映する。
func (s *Store) update(fn func(*stateRow)) error {
	return s.tryUpdate(func(st *stateRow) error {
		fn(st)
		return nil
	})
}

// tryUpdate は update と同じだが、fn がエラーを返したら何も書かずにそのエラーを返す。
func (s *Store) tryUpdate(fn func(*stateRow) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.state
	next.Workspaces = append([]workspaceRow(nil), s.state.Workspaces...)
	next.Tasks = append([]taskRow(nil), s.state.Tasks...)
	next.Outbox = maps.Clone(s.state.Outbox)
	if err := fn(&next); err != nil {
		return err
	}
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
