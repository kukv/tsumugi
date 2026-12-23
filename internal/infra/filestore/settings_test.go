package filestore_test

import (
	"context"
	"errors"
	"os"
	"reflect"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func TestSettingsLocationsRoundTrip(t *testing.T) {
	dir := abs(t, t.TempDir())
	ctx := context.Background()

	got, err := open(t, dir).Settings().Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.Ready() {
		t.Fatalf("保存していないのに Ready: %+v", got)
	}

	l, err := settings.NewLocations([]fspath.Abs{abs(t, fspathtest.Path("/src")), abs(t, fspathtest.Path("/ghq"))}, abs(t, fspathtest.Path("/w")))
	if err != nil {
		t.Fatal(err)
	}
	want := settings.Settings{Locations: l}
	if err := open(t, dir).Settings().Save(ctx, want); err != nil {
		t.Fatal(err)
	}
	got, err = open(t, dir).Settings().Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Load = %+v, want %+v", got, want)
	}
}

func TestSettingsLoad(t *testing.T) {
	load := func(t *testing.T, row string) (settings.Settings, error) {
		t.Helper()
		dir := abs(t, t.TempDir())
		body := `{"version":2,"settings":` + jsonPaths(row) + `}`
		if err := os.WriteFile(dir.Join("state.json").String(), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		return open(t, dir).Settings().Load(context.Background())
	}

	t.Run("置き場所が片方だけなら未設定", func(t *testing.T) {
		for _, row := range []string{
			`{"repoRoots":[],"workspaceRoot":"/w"}`,
			`{"repoRoots":["/src"],"workspaceRoot":""}`,
		} {
			got, err := load(t, row)
			if err != nil || got.Ready() {
				t.Errorf("%s: Load = %+v, %v", row, got, err)
			}
		}
	})
	t.Run("相対パスは壊れた保存データ", func(t *testing.T) {
		for _, row := range []string{
			`{"repoRoots":["src"],"workspaceRoot":"/w"}`,
			`{"repoRoots":["/src"],"workspaceRoot":"w"}`,
		} {
			_, err := load(t, row)
			if err == nil || errors.Is(err, domain.ErrValidation) {
				t.Errorf("%s: err = %v, want ドメインエラーでないエラー", row, err)
			}
		}
	})
}

func TestSettingsIgnoresLegacyTerminalCommand(t *testing.T) {
	// 前の版が書いた terminalCommand が残っていても、読めて置き場所が保たれ、保存し直せる
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	body := `{"version":2,"settings":` + jsonPaths(`{"terminalCommand":"open -a Terminal {script}","repoRoots":["/src"],"workspaceRoot":"/w"}`) + `}`
	if err := os.WriteFile(dir.Join("state.json").String(), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	repo := open(t, dir).Settings()

	got, err := repo.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if want := []fspath.Abs{abs(t, fspathtest.Path("/src"))}; !reflect.DeepEqual(got.Locations.RepoRoots, want) {
		t.Fatalf("RepoRoots = %v, want %v", got.Locations.RepoRoots, want)
	}
	if want := abs(t, fspathtest.Path("/w")); got.Locations.WorkspaceRoot != want {
		t.Fatalf("WorkspaceRoot = %v, want %v", got.Locations.WorkspaceRoot, want)
	}
	if err := repo.Save(ctx, got); err != nil {
		t.Fatal(err)
	}
}
