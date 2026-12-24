package settings_test

import (
	"context"
	"errors"
	"slices"
	"testing"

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

	t.Run("作ってから保存する", func(t *testing.T) {
		r := &repository{}
		d := &dirs{r: r}
		if err := appsettings.NewService(r, d).SaveLocations(ctx, l); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(d.ensured, []fspath.Abs{l.WorkspaceRoot}) || d.savedAlready {
			t.Fatalf("ensured = %v, savedAlready = %v", d.ensured, d.savedAlready)
		}
		if !r.saved.Ready() {
			t.Fatalf("saved = %+v", r.saved)
		}
	})

	t.Run("作れなければ保存しない", func(t *testing.T) {
		r := &repository{}
		fail := errors.New("mkdir")
		if err := appsettings.NewService(r, &dirs{r: r, err: fail}).SaveLocations(ctx, l); !errors.Is(err, fail) {
			t.Fatalf("err = %v", err)
		}
		if r.ok {
			t.Fatalf("保存した: %+v", r.saved)
		}
	})
}
