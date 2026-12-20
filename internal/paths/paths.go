// Package paths は OS ごとに変わるパスをまとめる（今は Mac のみ）。
package paths

import (
	"os"
	"path/filepath"
)

// AppSupportDir は ~/Library/Application Support/tsumugi を返す。
func AppSupportDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "Application Support", "tsumugi"), nil
}

// WorkspacesRoot は ~/dev/workspaces を返す。
func WorkspacesRoot() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "dev", "workspaces"), nil
}
