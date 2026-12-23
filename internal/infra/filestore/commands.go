package filestore

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain/command"
)

var _ session.CommandStore = (*CommandsRepository)(nil)

// commandRow は commands.json の配列の 1 件。
type commandRow struct {
	Name         string `json:"name"`
	Description  string `json:"description,omitempty"`
	ArgumentHint string `json:"argumentHint,omitempty"`
}

// CommandsRepository は app/session.CommandStore の実装。
// 件数が多いので state.json には入れず、commands.json に分けて書く。
type CommandsRepository struct {
	store *Store
}

func (r *CommandsRepository) path() string { return r.store.dir.Join("commands.json").String() }

// Last は最後に保存した一覧を返す。ファイルがなければ空。
func (r *CommandsRepository) Last(_ context.Context) ([]command.Command, error) {
	r.store.mu.Lock()
	defer r.store.mu.Unlock()
	b, err := os.ReadFile(r.path())
	if errors.Is(err, os.ErrNotExist) {
		return []command.Command{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("commands.json を読めません: %w", err)
	}
	var rows []commandRow
	if err := json.Unmarshal(b, &rows); err != nil {
		return nil, fmt.Errorf("commands.json が壊れています: %v", err)
	}
	cmds := make([]command.Command, 0, len(rows))
	for _, row := range rows {
		cmds = append(cmds, command.Command{Name: row.Name, Description: row.Description, ArgumentHint: row.ArgumentHint})
	}
	return cmds, nil
}

// SaveLast は一覧を一時ファイルに書いてから rename で置き換える。
func (r *CommandsRepository) SaveLast(_ context.Context, cmds []command.Command) error {
	rows := make([]commandRow, 0, len(cmds))
	for _, c := range cmds {
		rows = append(rows, commandRow{Name: c.Name, Description: c.Description, ArgumentHint: c.ArgumentHint})
	}
	b, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	r.store.mu.Lock()
	defer r.store.mu.Unlock()
	tmp := r.path() + ".tmp"
	if err := os.WriteFile(tmp, b, filePerm); err != nil {
		return fmt.Errorf("commands.json を書けません: %w", err)
	}
	if err := os.Rename(tmp, r.path()); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("commands.json を置き換えられません: %w", err)
	}
	return nil
}
