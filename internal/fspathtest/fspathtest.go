// Package fspathtest はテストの中のパスを、動いている OS に合わせる補助。
// テストは `/a/b` のような Unix の書き方で書き、Windows では `C:\a\b` として扱う。
package fspathtest

import (
	"os"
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

// Symlink は os.Symlink で newname に oldname を指すリンクを作る。
// Windows ではリンクを作る権限の無い runner があるので、作れなければ t.Skip する。
// それ以外の OS では作れないのはおかしいので t.Fatal する(リンクを確かめるテストが黙って飛ばないように)。
func Symlink(t testing.TB, oldname, newname string) {
	t.Helper()
	if err := os.Symlink(oldname, newname); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("シンボリックリンクを作れない: %v", err)
		}
		t.Fatal(err)
	}
}
