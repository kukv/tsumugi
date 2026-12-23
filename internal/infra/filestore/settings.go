package filestore

import (
	"context"

	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
)

var _ appsettings.Repository = (*SettingsRepository)(nil)

type settingsRow struct {
	TerminalCommand string   `json:"terminalCommand"`
	RepoRoots       []string `json:"repoRoots"`
	WorkspaceRoot   string   `json:"workspaceRoot"`
}

// SettingsRepository は app/settings.Repository の実装。
type SettingsRepository struct {
	store *Store
}

// Load は保存した設定を返す。コマンドが空ならゼロ値(保存が無い)、置き場所が空なら未設定にする(それぞれ別に見る)。
func (r *SettingsRepository) Load(_ context.Context) (settings.Settings, error) {
	var out settings.Settings
	err := r.store.view(func(st stateRow) error {
		if st.Settings.TerminalCommand != "" {
			cmd, err := settings.NewTerminalCommand(st.Settings.TerminalCommand)
			if err != nil {
				return corrupt("設定", err)
			}
			out.Terminal = cmd
		}
		l, err := st.Settings.locations()
		if err != nil {
			return corrupt("設定", err)
		}
		out.Locations = l
		return nil
	})
	if err != nil {
		return settings.Settings{}, err
	}
	return out, nil
}

// locations はどちらかの置き場所が空なら、ゼロ値(未設定)を返す。
func (row settingsRow) locations() (settings.Locations, error) {
	if len(row.RepoRoots) == 0 || row.WorkspaceRoot == "" {
		return settings.Locations{}, nil
	}
	roots := make([]fspath.Abs, 0, len(row.RepoRoots))
	for _, raw := range row.RepoRoots {
		root, err := fspath.NewAbs(raw)
		if err != nil {
			return settings.Locations{}, err
		}
		roots = append(roots, root)
	}
	workspaceRoot, err := fspath.NewAbs(row.WorkspaceRoot)
	if err != nil {
		return settings.Locations{}, err
	}
	return settings.NewLocations(roots, workspaceRoot)
}

func (r *SettingsRepository) Save(_ context.Context, s settings.Settings) error {
	row := settingsRow{
		TerminalCommand: s.Terminal.String(),
		RepoRoots:       []string{},
		WorkspaceRoot:   s.Locations.WorkspaceRoot.String(),
	}
	for _, root := range s.Locations.RepoRoots {
		row.RepoRoots = append(row.RepoRoots, root.String())
	}
	return r.store.update(func(st *stateRow) {
		st.Settings = row
	})
}
