// Package logfile はアプリのログを書くファイルを開く。
package logfile

import (
	"errors"
	"fmt"
	"io/fs"
	"os"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

const (
	name = "tsumugi.log"
	// maxSize に達したログは、次に開くときに 1 つ前の分(tsumugi.log.1)へ移す。
	maxSize = 5 << 20
)

// Open は dir の tsumugi.log を、続きに書き足す形で開く。dir が無ければ作る。
func Open(dir fspath.Abs) (*os.File, error) {
	if err := os.MkdirAll(dir.String(), 0o700); err != nil {
		return nil, fmt.Errorf("ログのディレクトリを作れません: %w", err)
	}
	path := dir.Join(name).String()
	info, err := os.Stat(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return nil, fmt.Errorf("ログを調べられません: %w", err)
	case info.Size() >= maxSize:
		if err := os.Rename(path, path+".1"); err != nil {
			return nil, fmt.Errorf("古いログを移せません: %w", err)
		}
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600) //nolint:gosec // 場所は config が決めた固定のパス
	if err != nil {
		return nil, fmt.Errorf("ログを開けません: %w", err)
	}
	return f, nil
}
