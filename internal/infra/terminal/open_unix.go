//go:build !windows

package terminal

import (
	"context"
	"os/exec"

	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
)

// scriptExt は Terminal.app が開ける拡張子。
const scriptExt = ".command"

// DefaultCommand は、設定にターミナルのコマンドが保存されていないときに使うもの。
func DefaultCommand() settings.TerminalCommand {
	return mustCommand("open -a Terminal {script}")
}

func render(dir fspath.Abs, env, argv []string) []byte {
	return []byte(Script(dir, env, argv))
}

// quoteScript は sh の 1 つの語として読める形にする。
func quoteScript(p fspath.Abs) string { return quote(p.String()) }

func shellCommand(ctx context.Context, line string) *exec.Cmd {
	return exec.CommandContext(ctx, "/bin/sh", "-c", line) //nolint:gosec // 利用者が設定したコマンドを実行するのが目的
}
