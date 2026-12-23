//go:build !windows

package shellenv

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func fakeShell(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "fakesh")
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body+"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestLoginShellEnv(t *testing.T) {
	sh := fakeShell(t, `printf 'motd ゴミ\nA=junk\0__TSUMUGI_ENV__A=1\0B=x y\0noequals\0C=\0'`)
	got, err := LoginShellEnv(context.Background(), sh)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"A=1", "B=x y", "C="}; !reflect.DeepEqual(got, want) {
		t.Errorf("env = %q, want %q", got, want)
	}

	t.Run("時間切れ", func(t *testing.T) {
		old := loginShellTimeout
		loginShellTimeout = 200 * time.Millisecond
		t.Cleanup(func() { loginShellTimeout = old })
		slow := fakeShell(t, "exec sleep 10")
		start := time.Now()
		_, err := LoginShellEnv(context.Background(), slow)
		if err == nil || !strings.Contains(err.Error(), "timed out") {
			t.Fatalf("err = %v, want 時間切れ", err)
		}
		if time.Since(start) > 5*time.Second {
			t.Errorf("時間切れが効いていない: %v", time.Since(start))
		}
	})

	t.Run("目印がない", func(t *testing.T) {
		if _, err := LoginShellEnv(context.Background(), fakeShell(t, "echo hi")); err == nil {
			t.Error("目印が無いのにエラーにならない")
		}
	})
}

func TestImport(t *testing.T) {
	t.Setenv("PATH", "/usr/bin")
	t.Setenv("TSUMUGI_TEST_A", "")
	t.Setenv("SHELL", fakeShell(t, `printf '__TSUMUGI_ENV__PATH=/opt/x:/usr/bin\0TSUMUGI_TEST_A=1\0PWD=/elsewhere\0SHLVL=9\0'`))
	t.Setenv("PWD", "/keep")
	t.Setenv("SHLVL", "1")
	Import(context.Background())
	if got := os.Getenv("PATH"); got != "/opt/x:/usr/bin" {
		t.Errorf("PATH = %q", got)
	}
	if got := os.Getenv("TSUMUGI_TEST_A"); got != "1" {
		t.Errorf("TSUMUGI_TEST_A = %q", got)
	}
	if os.Getenv("PWD") != "/keep" || os.Getenv("SHLVL") != "1" {
		t.Errorf("PWD/SHLVL が上書きされた: %q %q", os.Getenv("PWD"), os.Getenv("SHLVL"))
	}

	// PATH が空か無い結果は取り込まない。
	t.Setenv("SHELL", fakeShell(t, `printf '__TSUMUGI_ENV__PATH=\0TSUMUGI_TEST_A=2\0'`))
	Import(context.Background())
	if got := os.Getenv("PATH"); got != "/opt/x:/usr/bin" {
		t.Errorf("空の PATH で上書きされた: %q", got)
	}
	if got := os.Getenv("TSUMUGI_TEST_A"); got != "1" {
		t.Errorf("PATH の無い結果が取り込まれた: %q", got)
	}
}
