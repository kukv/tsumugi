package terminal_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/app/session"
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

func requireZsh(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("zsh"); err != nil {
		t.Skip("zsh がない")
	}
}

func writeScript(t *testing.T, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "run.command")
	if err := os.WriteFile(p, []byte(content), 0o700); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestScriptQuoting(t *testing.T) {
	requireZsh(t)
	dir := filepath.Join(t.TempDir(), "a b's dir")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	env := []string{"MULTI=一行目\n二行目", "DOLLAR=\"$HOME\" `date` $(date)", "JA=日本語'quote"}
	long := strings.Repeat("とても長い日本語の引数です。", 40)
	args := []string{"it's \"q\" $HOME", long, "`date`"}
	script := terminal.Script(abs(t, dir), env, append([]string{"printf", `%s\n`}, args...))

	path := writeScript(t, script)
	if out, err := exec.Command("zsh", "-n", path).CombinedOutput(); err != nil {
		t.Fatalf("zsh -n: %v: %s", err, out)
	}
	out, err := exec.Command("zsh", path).CombinedOutput()
	if err != nil {
		t.Fatalf("zsh: %v: %s", err, out)
	}
	want := strings.Join(args, "\n") + "\n"
	if string(out) != want {
		t.Errorf("出力 = %q, want %q", out, want)
	}

	// env は export され、cd も効く。
	probe := terminal.Script(abs(t, dir), env, []string{"sh", "-c", `printf '%s|%s|%s|%s' "$MULTI" "$DOLLAR" "$JA" "$PWD"`})
	out, err = exec.Command("zsh", writeScript(t, probe)).CombinedOutput()
	if err != nil {
		t.Fatalf("zsh: %v: %s", err, out)
	}
	resolved, _ := filepath.EvalSymlinks(dir)
	got := string(out)
	if i := strings.LastIndex(got, "|"); i >= 0 {
		if pwd, err := filepath.EvalSymlinks(got[i+1:]); err == nil {
			got = got[:i+1] + pwd
		}
	}
	wantProbe := "一行目\n二行目|\"$HOME\" `date` $(date)|日本語'quote|" + resolved
	if got != wantProbe {
		t.Errorf("env/cwd = %q, want %q", out, wantProbe)
	}
}

func TestScriptRemovesItself(t *testing.T) {
	requireZsh(t)
	dir := t.TempDir()
	path := writeScript(t, terminal.Script(abs(t, dir), nil, []string{"true"}))
	if out, err := exec.Command("zsh", path).CombinedOutput(); err != nil {
		t.Fatalf("zsh: %v: %s", err, out)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("実行後もスクリプトが残っている: err = %v", err)
	}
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

func TestCommandTerminalRunsCommand(t *testing.T) {
	tmp := t.TempDir()
	scriptDir := filepath.Join(tmp, "scripts") // まだ無い
	copied := filepath.Join(tmp, "copied")
	term := commandTerminal(t, scriptDir, "cp {script} "+copied)

	dir := abs(t, tmp)
	env := []string{"K=v"}
	argv := []string{"claude", "--resume", "abc"}
	if err := term.Open(context.Background(), dir, env, argv); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(copied)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != terminal.Script(dir, env, argv) {
		t.Errorf("コピーされた中身 = %q", got)
	}
	entries, err := os.ReadDir(scriptDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || !strings.HasSuffix(entries[0].Name(), ".command") {
		t.Fatalf("ScriptDir の中身 = %v", entries)
	}
	info, err := entries[0].Info()
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Errorf("スクリプトの権限 = %v, want 0700", info.Mode().Perm())
	}
}

func TestCommandTerminalReportsFailure(t *testing.T) {
	tmp := t.TempDir()
	term := commandTerminal(t, filepath.Join(tmp, "scripts"), "sh -c 'echo bad >&2; exit 1' {script}")
	err := term.Open(context.Background(), abs(t, tmp), nil, []string{"claude"})
	if err == nil {
		t.Fatal("0 以外で終わったのにエラーがない")
	}
	if !strings.Contains(err.Error(), "bad") {
		t.Errorf("エラーに stderr が含まれない: %v", err)
	}
}
