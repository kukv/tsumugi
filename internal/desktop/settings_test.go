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

func TestServiceSettings(t *testing.T) {
	custom, err := settings.NewTerminalCommand("open -a iTerm {script}")
	if err != nil {
		t.Fatal(err)
	}
	repo := &settingsRepository{saved: settings.Settings{Terminal: custom}}
	s := NewService(Deps{Settings: appsettings.NewService(repo, nil, testDefaultTerminal())})

	t.Run("今のコマンドと既定のコマンドを返す", func(t *testing.T) {
		got, err := s.Settings()
		if err != nil {
			t.Fatal(err)
		}
		want := SettingsView{TerminalCommand: "open -a iTerm {script}", DefaultTerminalCommand: testDefaultTerminal().String(), RepoRoots: []string{}}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("Settings() = %+v, want %+v", got, want)
		}
	})

	t.Run("保存の無いコマンドは既定を表示する", func(t *testing.T) {
		s := NewService(Deps{Settings: appsettings.NewService(&settingsRepository{}, nil, testDefaultTerminal())})
		got, err := s.Settings()
		if err != nil {
			t.Fatal(err)
		}
		if def := testDefaultTerminal().String(); got.TerminalCommand != def || got.DefaultTerminalCommand != def {
			t.Fatalf("Settings() = %+v, want %q", got, def)
		}
	})

	t.Run("保存は既定のコマンドを見ない", func(t *testing.T) {
		in := SettingsView{TerminalCommand: "open -a Ghostty {script}", DefaultTerminalCommand: "ignored"}
		if err := s.SaveSettings(in); err != nil {
			t.Fatal(err)
		}
		if got := repo.saved.Terminal.String(); got != "open -a Ghostty {script}" {
			t.Fatalf("saved = %q", got)
		}
	})
}
