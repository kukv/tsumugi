//go:build !windows

package terminal_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/infra/terminal"
)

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

func TestCommandTerminalRunsCommand(t *testing.T) {
	copied := func(tmp string) string { return filepath.Join(tmp, "copied") }
	testRunsCommand(t, func(tmp string) string { return "cp {script} " + copied(tmp) }, []string{"claude", "--resume", "abc"}, func(t *testing.T, o opened) {
		got, err := os.ReadFile(copied(o.tmp))
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != terminal.Script(o.dir, o.env, o.argv) {
			t.Errorf("コピーされた中身 = %q", got)
		}
		entries, err := os.ReadDir(o.scriptDir)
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
	})
}

func TestCommandTerminalReportsFailure(t *testing.T) {
	testReportsFailure(t, "sh -c 'echo bad >&2; exit 1' {script}")
}

func TestCommandTerminalDoesNotWaitForBackgroundChild(t *testing.T) {
	tmp := t.TempDir()
	term := commandTerminal(t, filepath.Join(tmp, "scripts"), "sh -c 'sleep 5 & exit 0' {script}")
	start := time.Now()
	if err := term.Open(context.Background(), abs(t, tmp), nil, []string{"claude"}); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > 3*time.Second {
		t.Errorf("バックグラウンドの子を待っている: %v", d)
	}
	entries, _ := os.ReadDir(filepath.Join(tmp, "scripts"))
	if len(entries) != 1 {
		t.Errorf("成功時はスクリプトを消さない: %v", entries)
	}
}

func TestCommandTerminalTimesOut(t *testing.T) {
	testTimesOut(t, "sleep 60 # {script}")
}

func TestCommandTerminalRemovesScriptOnFailure(t *testing.T) {
	testRemovesScriptOnFailure(t, "sh -c 'exit 1' {script}")
}

// {script} は sh で 1 つの語として読める形に引用される(空白と単一引用符を含むパスでも)。
func TestDefaultQuoteScriptForShell(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("sh がない")
	}
	path := abs(t, "/tmp/a b/it's.sh")
	cmd, err := settings.NewTerminalCommand("{script}")
	if err != nil {
		t.Fatal(err)
	}
	got, err := exec.Command("sh", "-c", "printf '%s\\n' "+cmd.Expand(terminal.QuoteScriptForTest(path))).Output()
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != path.String()+"\n" {
		t.Errorf("展開後の出力 = %q, want %q", got, path.String()+"\n")
	}
	if got := terminal.DefaultCommand().String(); got != "open -a Terminal {script}" {
		t.Errorf("DefaultCommand = %q", got)
	}
}
