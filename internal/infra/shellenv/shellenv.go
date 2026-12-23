//go:build !windows

// Package shellenv はログインシェルの環境変数を取り込む infra。
// Finder や Dock から開いた .app は、シェルの PATH を引き継がないため。
package shellenv

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"strings"
	"time"
)

const marker = "__TSUMUGI_ENV__"

// テストで短くするため変数にしている。
var loginShellTimeout = 5 * time.Second

// skipKeys はログインシェル側の作業状態で、アプリには持ち込まない。
var skipKeys = map[string]bool{"PWD": true, "OLDPWD": true, "SHLVL": true, "_": true}

// LoginShellEnv は shell をログイン・対話シェルで起動し、その環境変数("K=V")を返す。
func LoginShellEnv(ctx context.Context, shell string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, loginShellTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, shell, "-l", "-i", "-c", "printf '"+marker+"'; env -0") //nolint:gosec // shell は $SHELL か既定値
	cmd.WaitDelay = time.Second
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, fmt.Errorf("login shell %s: timed out after %s", shell, loginShellTimeout)
		}
		return nil, fmt.Errorf("login shell %s: %w: %s", shell, err, strings.TrimSpace(stderr.String()))
	}
	_, rest, found := bytes.Cut(out, []byte(marker))
	if !found {
		return nil, fmt.Errorf("login shell %s: marker not found in output", shell)
	}
	env := []string{}
	for _, entry := range bytes.Split(rest, []byte{0}) {
		if bytes.IndexByte(entry, '=') > 0 {
			env = append(env, string(entry))
		}
	}
	return env, nil
}

// Import は $SHELL(空なら /bin/zsh)の環境変数を os.Setenv で取り込む。
// 失敗したときや、結果に PATH が無いときは、ログに残して何もしない。
func Import(ctx context.Context) {
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/zsh"
	}
	env, err := LoginShellEnv(ctx, shell)
	if err != nil {
		slog.Warn("ログインシェルの環境変数を取り込めません", "shell", shell, "err", err)
		return
	}
	hasPath := false
	for _, kv := range env {
		if v, ok := strings.CutPrefix(kv, "PATH="); ok && v != "" {
			hasPath = true
		}
	}
	if !hasPath {
		slog.Warn("ログインシェルの環境変数に PATH が無いので取り込みません", "shell", shell)
		return
	}
	for _, kv := range env {
		k, v, _ := strings.Cut(kv, "=")
		if skipKeys[k] {
			continue
		}
		_ = os.Setenv(k, v)
	}
}
