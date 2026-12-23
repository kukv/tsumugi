package settings_test

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

// repository は settings.Repository のインメモリ実装。保存がなければゼロ値を返す。
type repository struct {
	saved settings.Settings
	ok    bool
}

func (r *repository) Load(context.Context) (settings.Settings, error) {
	if !r.ok {
		return settings.Settings{}, nil
	}
	return r.saved, nil
}

func (r *repository) Save(_ context.Context, s settings.Settings) error {
	r.saved, r.ok = s, true
	return nil
}

// dirs は settings.Dirs のフェイク。渡されたパスと、そのときまでに保存していたかを覚える。
type dirs struct {
	r            *repository
	err          error
	ensured      []fspath.Abs
	savedAlready bool
}

func (d *dirs) EnsureDir(_ context.Context, dir fspath.Abs) error {
	d.ensured = append(d.ensured, dir)
	d.savedAlready = d.r.ok
	return d.err
}

func terminal(t *testing.T) settings.TerminalCommand {
	t.Helper()
	cmd, err := settings.NewTerminalCommand("open -a iTerm {script}")
	if err != nil {
		t.Fatal(err)
	}
	return cmd
}

// defaultTerminal は NewService に渡す既定のコマンド。
func defaultTerminal(t *testing.T) settings.TerminalCommand {
	t.Helper()
	cmd, err := settings.NewTerminalCommand("open -a Terminal {script}")
	if err != nil {
		t.Fatal(err)
	}
	return cmd
}

func locations(t *testing.T) settings.Locations {
	t.Helper()
	root, err := fspath.NewAbs(fspathtest.Path("/src"))
	if err != nil {
		t.Fatal(err)
	}
	ws, err := fspath.NewAbs(fspathtest.Path("/w"))
	if err != nil {
		t.Fatal(err)
	}
	l, err := settings.NewLocations([]fspath.Abs{root}, ws)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func TestSaveLocationsEnsuresWorkspaceRoot(t *testing.T) {
	ctx := context.Background()
	l := locations(t)

	t.Run("作ってから保存し、ターミナルのコマンドは変えない", func(t *testing.T) {
		cmd := terminal(t)
		r := &repository{}
		d := &dirs{r: r}
		if err := appsettings.NewService(r, d, defaultTerminal(t)).SaveLocations(ctx, l); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(d.ensured, []fspath.Abs{l.WorkspaceRoot}) || d.savedAlready {
			t.Fatalf("ensured = %v, savedAlready = %v", d.ensured, d.savedAlready)
		}
		// 保存の無いコマンドは、既定で埋めずに保存の無いまま残す
		if !r.saved.Ready() || !r.saved.Terminal.IsZero() {
			t.Fatalf("saved = %+v", r.saved)
		}

		r.saved = settings.Settings{Terminal: cmd}
		if err := appsettings.NewService(r, d, defaultTerminal(t)).SaveLocations(ctx, l); err != nil {
			t.Fatal(err)
		}
		if r.saved.Terminal != cmd {
			t.Fatalf("terminal = %s, want %s", r.saved.Terminal, cmd)
		}
	})

	t.Run("作れなければ保存しない", func(t *testing.T) {
		r := &repository{}
		fail := errors.New("mkdir")
		if err := appsettings.NewService(r, &dirs{r: r, err: fail}, defaultTerminal(t)).SaveLocations(ctx, l); !errors.Is(err, fail) {
			t.Fatalf("err = %v", err)
		}
		if r.ok {
			t.Fatalf("保存した: %+v", r.saved)
		}
	})
}

func TestGetFillsDefaultTerminal(t *testing.T) {
	ctx := context.Background()
	def := defaultTerminal(t)
	l := locations(t)
	r := &repository{saved: settings.Settings{Locations: l}, ok: true}
	svc := appsettings.NewService(r, &dirs{r: r}, def)
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.Terminal != def || got.Locations.WorkspaceRoot != l.WorkspaceRoot {
		t.Fatalf("Get = %+v, want terminal %s", got, def)
	}
	if svc.DefaultTerminal() != def {
		t.Fatalf("DefaultTerminal = %s, want %s", svc.DefaultTerminal(), def)
	}

	custom := terminal(t)
	r.saved.Terminal = custom
	if got, err := svc.Get(ctx); err != nil || got.Terminal != custom {
		t.Fatalf("保存したコマンドを既定で上書きした: %+v, %v", got, err)
	}
}

func TestSaveTerminalKeepsLocations(t *testing.T) {
	ctx := context.Background()
	l := locations(t)
	r := &repository{saved: settings.Settings{Terminal: defaultTerminal(t), Locations: l}, ok: true}
	svc := appsettings.NewService(r, &dirs{r: r}, defaultTerminal(t))
	cmd := terminal(t)
	if err := svc.SaveTerminal(ctx, cmd); err != nil {
		t.Fatal(err)
	}
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.Terminal != cmd || !got.Ready() || !slices.Equal(got.Locations.RepoRoots, l.RepoRoots) || got.Locations.WorkspaceRoot != l.WorkspaceRoot {
		t.Fatalf("settings = %+v", got)
	}
}

// slowRepository は読んでから返すまで間を置き、「読む → 保存」のあいだに他の保存が割り込めるようにする。
type slowRepository struct {
	mu sync.Mutex
	repository
}

func (r *slowRepository) Load(ctx context.Context) (settings.Settings, error) {
	r.mu.Lock()
	st, err := r.repository.Load(ctx)
	r.mu.Unlock()
	time.Sleep(10 * time.Millisecond)
	return st, err
}

func (r *slowRepository) Save(ctx context.Context, s settings.Settings) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.repository.Save(ctx, s)
}

func TestConcurrentSavesKeepBoth(t *testing.T) {
	ctx := context.Background()
	l, cmd := locations(t), terminal(t)
	r := &slowRepository{}
	svc := appsettings.NewService(r, &dirs{r: &repository{}}, defaultTerminal(t))
	var wg sync.WaitGroup
	wg.Go(func() {
		if err := svc.SaveTerminal(ctx, cmd); err != nil {
			t.Error(err)
		}
	})
	wg.Go(func() {
		if err := svc.SaveLocations(ctx, l); err != nil {
			t.Error(err)
		}
	})
	wg.Wait()
	if r.saved.Terminal != cmd || !r.saved.Ready() {
		t.Fatalf("saved = %+v", r.saved)
	}
}
