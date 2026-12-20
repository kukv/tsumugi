// Package settings は利用者が変えられる設定の値を定義する。
package settings

import (
	"fmt"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

const scriptPlaceholder = "{script}"

// TerminalCommand はターミナルで起動スクリプトを開くコマンド。"{script}" を含む。
type TerminalCommand struct {
	value string
}

// NewTerminalCommand は前後の空白を除き、空か "{script}" を含まなければ ErrValidation を返す。
func NewTerminalCommand(raw string) (TerminalCommand, error) {
	v := strings.TrimSpace(raw)
	if v == "" || !strings.Contains(v, scriptPlaceholder) {
		return TerminalCommand{}, fmt.Errorf("%w: terminal command must contain %s: %q", domain.ErrValidation, scriptPlaceholder, raw)
	}
	return TerminalCommand{value: v}, nil
}

func DefaultTerminalCommand() TerminalCommand {
	return TerminalCommand{value: "open -a Terminal " + scriptPlaceholder}
}

func (c TerminalCommand) String() string { return c.value }

// Expand はすべての {script} を、単一引用符で囲んだパスに置き換える。
func (c TerminalCommand) Expand(script fspath.Abs) string {
	quoted := "'" + strings.ReplaceAll(script.String(), "'", `'\''`) + "'"
	return strings.ReplaceAll(c.value, scriptPlaceholder, quoted)
}

type Settings struct {
	Terminal TerminalCommand
}

func Default() Settings {
	return Settings{Terminal: DefaultTerminalCommand()}
}
