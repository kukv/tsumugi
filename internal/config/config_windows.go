package config

import (
	"errors"
	"fmt"
	"os"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// AppSupportDir は %AppData%\tsumugi を返す。
func AppSupportDir() (fspath.Abs, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return fspath.Abs{}, fmt.Errorf("アプリの設定の置き場所が分かりません: %w", err)
	}
	d, err := fspath.NewAbs(dir)
	if err != nil {
		return fspath.Abs{}, err
	}
	return d.Join("tsumugi"), nil
}

// LogDir は %LOCALAPPDATA%\tsumugi\logs を返す。
func LogDir() (fspath.Abs, error) {
	dir := os.Getenv("LOCALAPPDATA")
	if dir == "" {
		return fspath.Abs{}, errors.New("環境変数 LOCALAPPDATA が空なので、ログの置き場所が分かりません")
	}
	d, err := fspath.NewAbs(dir)
	if err != nil {
		return fspath.Abs{}, err
	}
	return d.Join("tsumugi", "logs"), nil
}
