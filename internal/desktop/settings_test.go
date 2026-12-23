package desktop

import (
	"context"
	"reflect"
	"testing"

	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	"github.com/kukv/tsumugi/internal/domain/settings"
)

// settingsRepository は保存済みの設定を返すだけのインメモリ実装。
type settingsRepository struct{ saved settings.Settings }

func (r *settingsRepository) Load(context.Context) (settings.Settings, error) { return r.saved, nil }

func (r *settingsRepository) Save(_ context.Context, s settings.Settings) error {
	r.saved = s
	return nil
}

// testDefaultTerminal は app/settings.NewService に渡す既定のコマンド(main.go では terminal.DefaultCommand())。
func testDefaultTerminal() settings.TerminalCommand {
	return must(settings.NewTerminalCommand("open -a Terminal {script}"))
}

// 置き場所が未設定でも、RepoRoots は null でなく [] で画面に届く
func TestServiceSettings(t *testing.T) {
	s := NewService(Deps{Settings: appsettings.NewService(&settingsRepository{}, nil, testDefaultTerminal())})
	got, err := s.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if want := (SettingsView{RepoRoots: []string{}}); !reflect.DeepEqual(got, want) {
		t.Fatalf("Settings() = %+v, want %+v", got, want)
	}
}
