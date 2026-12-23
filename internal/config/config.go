// Package config は OS ごとに変わる場所を決める(今は Mac のみ)。
package config

import (
	"fmt"
	"os"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// AppSupportDir は ~/Library/Application Support/tsumugi を返す。
func AppSupportDir() (fspath.Abs, error) {
	return underHome("Library", "Application Support", "tsumugi")
}

// LogDir は ~/Library/Logs/tsumugi を返す。
func LogDir() (fspath.Abs, error) {
	return underHome("Library", "Logs", "tsumugi")
}

// WorkspacesRoot は ~/dev/workspaces を返す。
func WorkspacesRoot() (fspath.Abs, error) {
	return underHome("dev", "workspaces")
}

func underHome(elem ...string) (fspath.Abs, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return fspath.Abs{}, fmt.Errorf("ホームディレクトリが分かりません: %w", err)
	}
	h, err := fspath.NewAbs(home)
	if err != nil {
		return fspath.Abs{}, err
	}
	return h.Join(elem...), nil
}
