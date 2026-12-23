package github

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/outcome"
)

var errNoOrigin = fmt.Errorf("%w: origin がありません", domain.ErrConflict)

// Remote は repoDir の本体の origin を読み、GitHub のリポジトリかを決める。
// github.com なら gh に聞かない。ほかのホストは gh がログインしているかで決め、
// gh が無いなど判定できないときは「GitHub ではない」と決めつけずにエラーにする。
func (g *GitHub) Remote(ctx context.Context, repoDir fspath.Abs) (outcome.Remote, error) {
	raw, err := originURL(ctx, repoDir)
	if err != nil {
		return outcome.Remote{}, err
	}
	host, owner, name, err := outcome.ParseOriginURL(raw)
	if err != nil {
		return outcome.Remote{}, err
	}
	if host == "github.com" {
		return outcome.NewRemote(host, owner, name, true), nil
	}
	if _, err := g.run(ctx, "auth", "status", "--hostname", host); err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "not logged in") {
			return outcome.NewRemote(host, owner, name, false), nil
		}
		return outcome.Remote{}, err
	}
	return outcome.NewRemote(host, owner, name, true), nil
}

// originURL は本体の origin の URL を読む。
// --git-dir を指定して、.git が壊れていても親のリポジトリを探しに行かないようにする。
func originURL(ctx context.Context, repoDir fspath.Abs) (string, error) {
	cmd := exec.CommandContext(ctx, "git", "--git-dir", repoDir.Join(".git").String(), "config", "--get", "remote.origin.url") //nolint:gosec // 引数は固定のサブコマンドと値オブジェクト
	out, err := cmd.Output()
	var exit *exec.ExitError
	switch {
	case errors.As(err, &exit) && exit.ExitCode() == 1: // 設定が無い
		return "", errNoOrigin
	case err != nil:
		reason := err.Error()
		if exit != nil && len(exit.Stderr) > 0 {
			reason = strings.TrimSpace(string(exit.Stderr))
		}
		return "", fmt.Errorf("%w: origin を読めませんでした: %s", domain.ErrConflict, reason)
	}
	url := strings.TrimSpace(string(out))
	if url == "" {
		return "", errNoOrigin
	}
	return url, nil
}
