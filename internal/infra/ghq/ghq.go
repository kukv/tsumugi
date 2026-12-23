// Package ghq は ghq コマンドでリポジトリの置き場所(ghq root)を調べる infra。
package ghq

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

type Ghq struct{}

func run(ctx context.Context, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "ghq", args...) //nolint:gosec // 引数は呼び出し側が固定で渡す
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("ghq %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return string(out), nil
}

func (Ghq) Root(ctx context.Context) (fspath.Abs, error) {
	out, err := run(ctx, "root")
	if err != nil {
		return fspath.Abs{}, err
	}
	return fspath.NewAbs(strings.TrimSpace(out))
}
