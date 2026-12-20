package settings_test

import (
	"context"
	"testing"

	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	"github.com/kukv/tsumugi/internal/domain/settings"
)

// repository は settings.Repository のインメモリ実装。保存がなければ Default を返す。
type repository struct {
	saved settings.Settings
	ok    bool
}

func (r *repository) Load(context.Context) (settings.Settings, error) {
	if !r.ok {
		return settings.Default(), nil
	}
	return r.saved, nil
}

func (r *repository) Save(_ context.Context, s settings.Settings) error {
	r.saved, r.ok = s, true
	return nil
}

func TestSettingsSave(t *testing.T) {
	svc := appsettings.NewService(&repository{})
	ctx := context.Background()
	cmd, err := settings.NewTerminalCommand("open -a iTerm {script}")
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.Save(ctx, settings.Settings{Terminal: cmd}); err != nil {
		t.Fatal(err)
	}
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.Terminal != cmd {
		t.Fatalf("terminal = %s, want %s", got.Terminal, cmd)
	}
}
