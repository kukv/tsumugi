package terminal

import (
	"strings"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// psQuoter は PowerShell の単一引用符の文字列にする。PowerShell は ' のほかに ‘ ’ ‚ ‛ も
// 単一引用符として読むので、どれも重ねて 1 文字に戻るようにする。
var psQuoter = strings.NewReplacer("'", "''", "\u2018", "\u2018\u2018", "\u2019", "\u2019\u2019", "\u201A", "\u201A\u201A", "\u201B", "\u201B\u201B")

func psQuote(s string) string { return "'" + psQuoter.Replace(s) + "'" }

// PowerShellScript は dir に移って env を設定し、argv を起動して終わるのを待つ PowerShell のスクリプトを返す。
// スクリプトは最初に自分自身を消す。claude は & ではなく ProcessStartInfo で起動し、引数は Windows の規則で
// 組んだ 1 本のコマンドラインで渡す(PowerShell 5.1 は引数の " と空文字を壊すため)。
// BOM は含めない(書くときに付ける)。env のキーは [A-Za-z_][A-Za-z0-9_]* であること（Open が検証する）。
func PowerShellScript(dir fspath.Abs, env []string, argv []string) string {
	var b strings.Builder
	b.WriteString("Remove-Item -LiteralPath $PSCommandPath -Force\n")
	b.WriteString("Set-Location -LiteralPath " + psQuote(dir.String()) + "\n")
	for _, kv := range env {
		k, v, _ := strings.Cut(kv, "=")
		b.WriteString("$env:" + k + " = " + psQuote(v) + "\n")
	}
	b.WriteString("$psi = New-Object System.Diagnostics.ProcessStartInfo\n")
	b.WriteString("$psi.FileName = (Get-Command -CommandType Application -Name " + psQuote(argv[0]) + " -ErrorAction Stop | Select-Object -First 1).Source\n")
	b.WriteString("$psi.Arguments = " + psQuote(windowsCommandLine(argv[1:])) + "\n")
	b.WriteString("$psi.WorkingDirectory = " + psQuote(dir.String()) + "\n")
	b.WriteString("$psi.UseShellExecute = $false\n")
	b.WriteString("$p = [System.Diagnostics.Process]::Start($psi)\n")
	b.WriteString("$p.WaitForExit()\n")
	b.WriteString("exit $p.ExitCode\n")
	return b.String()
}

// windowsCommandLine は、Windows の CommandLineToArgvW で args に戻るコマンドラインを組む。
func windowsCommandLine(args []string) string {
	parts := make([]string, 0, len(args))
	for _, a := range args {
		parts = append(parts, windowsArg(a))
	}
	return strings.Join(parts, " ")
}

// windowsArg は空か、空白・タブ・" を含むときだけ " で囲む。" の前の \ は倍にして \" にし、
// 囲んだときの末尾の \ も倍にする(閉じの " を逃がさないように)。それ以外の \ はそのまま。
func windowsArg(s string) string {
	if s != "" && !strings.ContainsAny(s, " \t\"") {
		return s
	}
	var b strings.Builder
	b.WriteByte('"')
	slashes := 0 // 直前に続いた \ の数
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '"' {
			b.WriteString(strings.Repeat(`\`, slashes+1))
		}
		b.WriteByte(c)
		if c == '\\' {
			slashes++
		} else {
			slashes = 0
		}
	}
	b.WriteString(strings.Repeat(`\`, slashes))
	b.WriteByte('"')
	return b.String()
}
