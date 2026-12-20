// Package terminal は利用者のターミナルで起動スクリプトを開く infra。
package terminal

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/settings"
)

// quote は単一引用符で囲む。中の単一引用符は、閉じて、エスケープして、開き直す形に置き換える。
func quote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// openTimeout はターミナルを開くコマンドを待つ上限。テストで短くするため変数にしている。
var openTimeout = 15 * time.Second

var envKey = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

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

// CommandTerminal は設定のコマンドでスクリプトを開く。
type CommandTerminal struct {
	ScriptDir fspath.Abs
	Command   func(ctx context.Context) (settings.TerminalCommand, error) // 開くたびに今の設定を読む
}

var _ session.Terminal = CommandTerminal{}

// Open はスクリプトを書き、設定のコマンドを実行する。コマンドが終わるまでは待つが、
// ターミナルのセッションが終わるまでは待たない。
func (t CommandTerminal) Open(ctx context.Context, dir fspath.Abs, env []string, argv []string) error {
	cmd, err := t.Command(ctx)
	if err != nil {
		return err
	}
	for _, kv := range env {
		k, _, _ := strings.Cut(kv, "=")
		if !envKey.MatchString(k) {
			return fmt.Errorf("%w: invalid env key: %q", domain.ErrValidation, k)
		}
	}
	path, err := t.writeScript(Script(dir, env, argv))
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, openTimeout)
	defer cancel()
	c := exec.CommandContext(ctx, "/bin/sh", "-c", cmd.Expand(path)) //nolint:gosec // 利用者が設定したコマンドを実行するのが目的
	// ターミナルが sh の子として stderr を握ったままでも、終わるのを待ち続けない。
	c.WaitDelay = time.Second
	var stderr bytes.Buffer
	c.Stderr = &stderr
	err = c.Run()
	switch {
	case ctx.Err() != nil:
		// ターミナルがスクリプトを実行しに来るかもしれないので、スクリプトは消さない（自分で消える）。
		return fmt.Errorf("terminal command: %w: %s", ctx.Err(), strings.TrimSpace(stderr.String()))
	case err == nil, errors.Is(err, exec.ErrWaitDelay):
		return nil
	default:
		_ = os.Remove(path.String())
		return fmt.Errorf("terminal command: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
}

func (t CommandTerminal) writeScript(content string) (fspath.Abs, error) {
	if err := os.MkdirAll(t.ScriptDir.String(), 0o750); err != nil {
		return fspath.Abs{}, fmt.Errorf("create script dir: %w", err)
	}
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return fspath.Abs{}, fmt.Errorf("random name: %w", err)
	}
	path := t.ScriptDir.Join(hex.EncodeToString(buf[:]) + ".command")
	f, err := os.OpenFile(path.String(), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o700) //nolint:gosec // ScriptDir は呼び出し側が決めたアプリの領域
	if err != nil {
		return fspath.Abs{}, fmt.Errorf("create script: %w", err)
	}
	if _, err := f.WriteString(content); err != nil {
		_ = f.Close()
		_ = os.Remove(path.String())
		return fspath.Abs{}, fmt.Errorf("write script: %w", err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(path.String())
		return fspath.Abs{}, fmt.Errorf("close script: %w", err)
	}
	return path, nil
}
