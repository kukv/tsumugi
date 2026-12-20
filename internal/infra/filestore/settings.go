package filestore

import (
	"context"

	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	"github.com/kukv/tsumugi/internal/domain/settings"
)

var _ appsettings.Repository = (*SettingsRepository)(nil)

type settingsRow struct {
	TerminalCommand string `json:"terminalCommand"`
}

// SettingsRepository は app/settings.Repository の実装。
type SettingsRepository struct {
	store *Store
}

// Load は保存した設定を返す。保存がなければ(コマンドが空なら)settings.Default()。
func (r *SettingsRepository) Load(_ context.Context) (settings.Settings, error) {
	out := settings.Default()
	err := r.store.view(func(st stateRow) error {
		if st.Settings.TerminalCommand == "" {
			return nil
		}
		cmd, err := settings.NewTerminalCommand(st.Settings.TerminalCommand)
		if err != nil {
			return corrupt("設定", err)
		}
		out = settings.Settings{Terminal: cmd}
		return nil
	})
	return out, err
}

func (r *SettingsRepository) Save(_ context.Context, s settings.Settings) error {
	return r.store.update(func(st *stateRow) {
		st.Settings = settingsRow{TerminalCommand: s.Terminal.String()}
	})
}
