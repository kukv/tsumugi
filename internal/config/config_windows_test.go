package config_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kukv/tsumugi/internal/config"
)

func TestDirsOnWindows(t *testing.T) {
	cfg, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	support, err := config.AppSupportDir()
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(cfg, "tsumugi"); support.String() != want {
		t.Fatalf("AppSupportDir = %q, want %q", support, want)
	}

	local := t.TempDir()
	t.Setenv("LOCALAPPDATA", local)
	logs, err := config.LogDir()
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(local, "tsumugi", "logs"); logs.String() != want {
		t.Fatalf("LogDir = %q, want %q", logs, want)
	}

	t.Setenv("LOCALAPPDATA", "")
	if got, err := config.LogDir(); err == nil {
		t.Fatalf("LOCALAPPDATA が空なのにエラーにならない: %q", got)
	}
}
