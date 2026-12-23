package terminal

import (
	"context"
	"os/exec"
	"syscall"

	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
)

const scriptExt = ".ps1"

// DefaultCommand は、設定にターミナルのコマンドが保存されていないときに使うもの。
func DefaultCommand() settings.TerminalCommand {
	return mustCommand("wt.exe powershell -NoProfile -ExecutionPolicy Bypass -File {script}")
}

// render は先頭に UTF-8 の BOM を付ける。Windows PowerShell 5.1 は BOM の無いスクリプトを ANSI で読むため。
func render(dir fspath.Abs, env, argv []string) []byte {
	return []byte("\uFEFF" + PowerShellScript(dir, env, argv))
}

// quoteScript は cmd.exe の 1 つの語として読める形にする(Windows のパスには " を使えない)。
func quoteScript(p fspath.Abs) string { return `"` + p.String() + `"` }

// shellCommand は line を cmd.exe で動かす。/s で外側の " だけを外させ、中身はそのまま読ませる。
// Go の引数の引用を通すと " が \" に変わるので、コマンドラインは CmdLine でそのまま渡す。
func shellCommand(ctx context.Context, line string) *exec.Cmd {
	c := exec.CommandContext(ctx, "cmd.exe")
	c.SysProcAttr = &syscall.SysProcAttr{CmdLine: `cmd.exe /d /s /c "` + line + `"`}
	return c
}
