package terminal_test

// OS ごとのテスト(terminal_unix_test.go / terminal_windows_test.go)が、その OS のコマンドを渡して呼ぶ本体。

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/infra/terminal"
)

var _ session.Terminal = terminal.CommandTerminal{}

func abs(t *testing.T, p string) fspath.Abs {
	t.Helper()
	a, err := fspath.NewAbs(p)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func commandTerminal(t *testing.T, scriptDir, raw string) terminal.CommandTerminal {
	t.Helper()
	cmd, err := settings.NewTerminalCommand(raw)
	if err != nil {
		t.Fatal(err)
	}
	return terminal.CommandTerminal{
		ScriptDir: abs(t, scriptDir),
		Command:   func(context.Context) (settings.TerminalCommand, error) { return cmd, nil },
	}
}

// opened は testRunsCommand が開いたときの値。verify に渡す。
type opened struct {
	tmp       string // 一時ディレクトリ。dir もここ
	scriptDir string // スクリプトを書く先(開く前は無い)
	dir       fspath.Abs
	env       []string
	argv      []string
}

// testRunsCommand は raw(tmp) のコマンドで argv を開き、verify でスクリプトが実行(かコピー)されたことを確かめる。
func testRunsCommand(t *testing.T, raw func(tmp string) string, argv []string, verify func(t *testing.T, o opened)) {
	t.Helper()
	tmp := t.TempDir()
	o := opened{
		tmp:       tmp,
		scriptDir: filepath.Join(tmp, "scripts"), // まだ無い
		dir:       abs(t, tmp),
		env:       []string{"K=v"},
		argv:      argv,
	}
	term := commandTerminal(t, o.scriptDir, raw(tmp))
	if err := term.Open(context.Background(), o.dir, o.env, o.argv); err != nil {
		t.Fatal(err)
	}
	verify(t, o)
}

// testReportsFailure は raw が stderr に "bad" を出して 0 以外で終わるとき、Open のエラーに stderr が入ることを確かめる。
func testReportsFailure(t *testing.T, raw string) {
	t.Helper()
	tmp := t.TempDir()
	term := commandTerminal(t, filepath.Join(tmp, "scripts"), raw)
	err := term.Open(context.Background(), abs(t, tmp), nil, []string{"claude"})
	if err == nil {
		t.Fatal("0 以外で終わったのにエラーがない")
	}
	if !strings.Contains(err.Error(), "bad") {
		t.Errorf("エラーに stderr が含まれない: %v", err)
	}
}

// testTimesOut は raw が終わらないとき、時間切れで返り、スクリプトを消さないことを確かめる。
func testTimesOut(t *testing.T, raw string) {
	t.Helper()
	tmp := t.TempDir()
	term := commandTerminal(t, filepath.Join(tmp, "scripts"), raw)
	terminal.SetOpenTimeoutForTest(t, 200*time.Millisecond)
	start := time.Now()
	err := term.Open(context.Background(), abs(t, tmp), nil, []string{"claude"})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err = %v, want DeadlineExceeded", err)
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("時間切れが効いていない: %v", d)
	}
	entries, _ := os.ReadDir(filepath.Join(tmp, "scripts"))
	if len(entries) != 1 {
		t.Errorf("時間切れではスクリプトを消さない: %v", entries)
	}
}

// testRemovesScriptOnFailure は raw が 0 以外で終わるとき、スクリプトを消すことを確かめる。
func testRemovesScriptOnFailure(t *testing.T, raw string) {
	t.Helper()
	tmp := t.TempDir()
	term := commandTerminal(t, filepath.Join(tmp, "scripts"), raw)
	if err := term.Open(context.Background(), abs(t, tmp), nil, []string{"claude"}); err == nil {
		t.Fatal("エラーがない")
	}
	if entries, _ := os.ReadDir(filepath.Join(tmp, "scripts")); len(entries) != 0 {
		t.Errorf("失敗時はスクリプトを消す: %v", entries)
	}
}

// キーの検証はコマンドを動かす前に行うので、どの OS でも同じ。
func TestCommandTerminalRejectsInvalidEnvKey(t *testing.T) {
	tmp := t.TempDir()
	term := commandTerminal(t, filepath.Join(tmp, "scripts"), "never-run {script}")
	for _, kv := range []string{"1A=x", "A B=x", "A;rm=x", "=x"} {
		err := term.Open(context.Background(), abs(t, tmp), []string{kv}, []string{"claude"})
		if !errors.Is(err, domain.ErrValidation) {
			t.Errorf("%q: err = %v, want ErrValidation", kv, err)
		}
	}
	if _, err := os.Stat(filepath.Join(tmp, "scripts")); !os.IsNotExist(err) {
		t.Error("不正なキーでスクリプトが書かれた")
	}
}
