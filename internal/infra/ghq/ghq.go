// Package ghq は ghq コマンドでリポジトリの置き場所と一覧を調べる infra。
package ghq

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"

	"github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

type Ghq struct{}

var _ workspace.Ghq = Ghq{}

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

func (Ghq) List(ctx context.Context) ([]repo.Path, error) {
	out, err := run(ctx, "list", "--full-path")
	if err != nil {
		return nil, err
	}
	return parseList(out), nil
}

// parseList は本体の絶対パスの行を読み、repo.NewPath に通らない行を飛ばす。
func parseList(out string) []repo.Path {
	paths := []repo.Path{}
	for _, line := range strings.Split(out, "\n") {
		if p, err := repo.NewPath(strings.TrimSpace(line)); err == nil {
			paths = append(paths, p)
		}
	}
	return paths
}
