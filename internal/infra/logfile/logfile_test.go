package logfile

import (
	"bytes"
	"os"
	"runtime"
	"testing"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

func logDir(t *testing.T) fspath.Abs {
	t.Helper()
	d, err := fspath.NewAbs(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return d.Join("Logs", "tsumugi")
}

func write(t *testing.T, dir fspath.Abs, s string) {
	t.Helper()
	f, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(s); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, p fspath.Abs) string {
	t.Helper()
	b, err := os.ReadFile(p.String())
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestOpenAppends(t *testing.T) {
	dir := logDir(t)
	write(t, dir, "1\n")
	write(t, dir, "2\n")
	if got := read(t, dir.Join("tsumugi.log")); got != "1\n2\n" {
		t.Errorf("log = %q, want 前の起動の続き", got)
	}
	if _, err := os.Stat(dir.Join("tsumugi.log.1").String()); !os.IsNotExist(err) {
		t.Errorf("小さいうちに分けた: err = %v", err)
	}
	info, err := os.Stat(dir.Join("tsumugi.log").String())
	if err != nil {
		t.Fatal(err)
	}
	// Windows のファイルは Unix の権限を持たない(Perm は読み書きできるかだけを表す)
	if got := info.Mode().Perm(); runtime.GOOS != "windows" && got != 0o600 {
		t.Errorf("mode = %o, want 600", got)
	}
}

func TestOpenRotatesLargeLog(t *testing.T) {
	dir := logDir(t)
	write(t, dir, "消える\n")
	if err := os.Rename(dir.Join("tsumugi.log").String(), dir.Join("tsumugi.log.1").String()); err != nil {
		t.Fatal(err)
	}
	big := string(bytes.Repeat([]byte("x"), maxSize))
	write(t, dir, big)
	write(t, dir, "新しい\n")
	if got := read(t, dir.Join("tsumugi.log")); got != "新しい\n" {
		t.Errorf("log の長さ = %d, want 新しい分だけ", len(got))
	}
	if got := read(t, dir.Join("tsumugi.log.1")); got != big {
		t.Errorf("1 つ前の log の長さ = %d, want %d", len(got), len(big))
	}
}

func TestOpenFails(t *testing.T) {
	dir := logDir(t)
	if err := os.MkdirAll(dir.Join("tsumugi.log").String(), 0o700); err != nil {
		t.Fatal(err)
	}
	if f, err := Open(dir); err == nil {
		_ = f.Close()
		t.Fatal("err = nil, want ファイルを開けないエラー")
	}
}
