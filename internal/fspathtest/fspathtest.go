// Package fspathtest はテストの中の絶対パスを、動いている OS の絶対パスにする補助。
// テストは `/a/b` のような Unix の書き方で書き、Windows では `C:\a\b` として扱う。
package fspathtest

import (
	"path/filepath"
	"runtime"
	"testing"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// Path は Unix ではそのまま、Windows では "C:" + filepath.FromSlash(unix) を返す。
func Path(unix string) string {
	if runtime.GOOS == "windows" {
		return "C:" + filepath.FromSlash(unix)
	}
	return unix
}

// Abs は fspath.NewAbs(Path(unix)) を返す。失敗したら t.Fatal する。
func Abs(t testing.TB, unix string) fspath.Abs {
	t.Helper()
	a, err := fspath.NewAbs(Path(unix))
	if err != nil {
		t.Fatal(err)
	}
	return a
}
