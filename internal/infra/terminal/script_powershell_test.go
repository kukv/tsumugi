package terminal_test

import (
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/fspathtest"
	"github.com/kukv/tsumugi/internal/infra/terminal"
)

func TestWindowsCommandLine(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"a b"}, `"a b"`},
		{[]string{`a"b`}, `"a\"b"`},
		{[]string{""}, `""`},
		{[]string{`a\b`}, `a\b`},
		{[]string{`a b\`}, `"a b\\"`},
		{[]string{"日本語"}, "日本語"},
		{[]string{`a\"b`}, `"a\\\"b"`},
		{[]string{"a\tb"}, "\"a\tb\""},
		{[]string{"--resume", "abc", ""}, `--resume abc ""`},
		{nil, ""},
	} {
		if got := terminal.WindowsCommandLineForTest(tc.args); got != tc.want {
			t.Errorf("windowsCommandLine(%q) = %s, want %s", tc.args, got, tc.want)
		}
	}
}

func TestPowerShellScriptQuoting(t *testing.T) {
	dir := fspathtest.Abs(t, "/a b/it's")
	env := []string{"X=$HOME 'q'", "J=左‘右’"}
	script := terminal.PowerShellScript(dir, env, []string{"claude", "it's", "$HOME"})
	lines := strings.Split(script, "\n")
	if lines[0] != "Remove-Item -LiteralPath $PSCommandPath -Force" {
		t.Errorf("1 行目 = %q", lines[0])
	}
	qdir := "'" + strings.ReplaceAll(dir.String(), "'", "''") + "'"
	for _, want := range []string{
		"Set-Location -LiteralPath " + qdir,
		"$psi.WorkingDirectory = " + qdir,
		"$env:X = '$HOME ''q'''",
		// PowerShell は ‘ ’ も単一引用符として読むので、これも重ねる
		"$env:J = '左‘‘右’’'",
		"$psi.FileName = (Get-Command -CommandType Application -Name 'claude' -ErrorAction Stop | Select-Object -First 1).Source",
		"$psi.Arguments = 'it''s $HOME'",
		"exit $p.ExitCode",
	} {
		if !strings.Contains(script, want+"\n") {
			t.Errorf("スクリプトに %q が無い:\n%s", want, script)
		}
	}
	if strings.HasPrefix(script, "\uFEFF") {
		t.Error("PowerShellScript が BOM を含む(書くときに付ける)")
	}
}
