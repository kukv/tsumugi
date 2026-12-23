package filestore_test

import (
	"context"
	"errors"
	"os"
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/command"
)

func TestCommandsLastEmptyWhenMissing(t *testing.T) {
	got, err := open(t, abs(t, t.TempDir())).Commands().Last(context.Background())
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ファイルが無いときの Last = %#v, %v", got, err)
	}
}

func TestCommandsSaveAndReload(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	want := []command.Command{
		{Name: "compact", Description: "会話を要約する", ArgumentHint: "<指示>"},
		{Name: "superpowers:brainstorming", Description: "案を出す"},
	}
	if err := open(t, dir).Commands().SaveLast(ctx, want); err != nil {
		t.Fatal(err)
	}
	got, err := open(t, dir).Commands().Last(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestCommandsBrokenFile(t *testing.T) {
	dir := abs(t, t.TempDir())
	if err := os.WriteFile(dir.Join("commands.json").String(), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := open(t, dir).Commands().Last(context.Background())
	if err == nil || errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("壊れたファイルは ErrNotFound でないエラー: %v", err)
	}
}
