package terminal

import (
	"strings"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// quote は単一引用符で囲む。中の単一引用符は、閉じて、エスケープして、開き直す形に置き換える。
func quote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// Script は dir に移って env を export し、argv を exec する zsh のスクリプトを返す。
// スクリプトは最初に自分自身を消す。env のキーは [A-Za-z_][A-Za-z0-9_]* であること（Open が検証する）。
func Script(dir fspath.Abs, env []string, argv []string) string {
	var b strings.Builder
	b.WriteString("#!/bin/zsh\n")
	b.WriteString("rm -f -- \"$0\"\n")
	b.WriteString("cd -- " + quote(dir.String()) + " || exit 1\n")
	for _, kv := range env {
		k, v, _ := strings.Cut(kv, "=")
		b.WriteString("export " + k + "=" + quote(v) + "\n")
	}
	b.WriteString("exec")
	for _, a := range argv {
		b.WriteString(" " + quote(a))
	}
	b.WriteString("\n")
	return b.String()
}
