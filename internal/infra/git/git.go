// Package git は git と gh のコマンドを呼ぶ infra。
package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"strings"

	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
)

const remote = "origin"

// Git は git コマンドで worktree とブランチを扱う。
type Git struct {
	// gh は origin/HEAD から分からないときのデフォルトブランチの問い合わせ(テストで差し替える)。
	gh func(ctx context.Context, dir fspath.Abs) (string, error)
}

func New() *Git { return &Git{gh: ghDefaultBranch} }

var _ apptask.Git = (*Git)(nil)

func ghDefaultBranch(ctx context.Context, dir fspath.Abs) (string, error) {
	cmd := exec.CommandContext(ctx, "gh", "repo", "view", "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name")
	cmd.Dir = dir.String()
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("gh repo view: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	return string(out), nil
}

// run は git を実行して標準出力をそのまま返す。失敗したときは終了コードも返す。
func run(ctx context.Context, args ...string) (stdout string, exitCode int, err error) {
	cmd := exec.CommandContext(ctx, "git", args...) //nolint:gosec // 引数は呼び出し側が固定のサブコマンドと値オブジェクトで組む
	var out, stderr bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		code := -1
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		}
		return out.String(), code, fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return out.String(), 0, nil
}

func (g *Git) Fetch(ctx context.Context, repoDir fspath.Abs) error {
	_, _, err := run(ctx, "-C", repoDir.String(), "fetch", remote)
	return err
}

// DefaultBranch は origin/HEAD を見て、分からなければ gh に聞く。どちらもだめなら ErrNotFound を返す。
func (g *Git) DefaultBranch(ctx context.Context, repoDir fspath.Abs) (branch.Name, error) {
	if out, _, err := run(ctx, "-C", repoDir.String(), "symbolic-ref", "--short", "refs/remotes/"+remote+"/HEAD"); err == nil {
		if b, err := branch.NewName(strings.TrimPrefix(strings.TrimSpace(out), remote+"/")); err == nil {
			return b, nil
		}
	}
	out, err := g.gh(ctx, repoDir)
	if err != nil {
		return branch.Name{}, fmt.Errorf("%w: default branch of %s: %v", domain.ErrNotFound, repoDir, err)
	}
	b, err := branch.NewName(strings.TrimSpace(out))
	if err != nil {
		return branch.Name{}, fmt.Errorf("%w: default branch of %s: %v", domain.ErrNotFound, repoDir, err)
	}
	return b, nil
}

// RemoteBranches は origin のブランチを名前順で返す。
func (g *Git) RemoteBranches(ctx context.Context, repoDir fspath.Abs) ([]branch.Name, error) {
	out, _, err := run(ctx, "-C", repoDir.String(), "for-each-ref", "--format=%(refname)", "refs/remotes/"+remote+"/")
	if err != nil {
		return nil, err
	}
	names := []branch.Name{}
	for _, line := range strings.Split(out, "\n") {
		short := strings.TrimPrefix(strings.TrimSpace(line), "refs/remotes/"+remote+"/")
		if short == "" || short == "HEAD" {
			continue
		}
		if b, err := branch.NewName(short); err == nil {
			names = append(names, b)
		}
	}
	return names, nil
}

// BranchExists はローカルか origin にブランチがあるかを返す。
func (g *Git) BranchExists(ctx context.Context, repoDir fspath.Abs, b branch.Name) (bool, error) {
	for _, ref := range []string{"refs/heads/" + b.String(), "refs/remotes/" + remote + "/" + b.String()} {
		_, code, err := run(ctx, "-C", repoDir.String(), "show-ref", "--verify", "--quiet", ref)
		switch {
		case err == nil:
			return true, nil
		case code == 1:
		default:
			return false, err
		}
	}
	return false, nil
}

// AddDetachedWorktree は origin/<base> から detached の worktree を作る。
func (g *Git) AddDetachedWorktree(ctx context.Context, repoDir, path fspath.Abs, base branch.Name) error {
	_, _, err := run(ctx, "-C", repoDir.String(), "worktree", "add", "--detach", path.String(), remote+"/"+base.String())
	return err
}

func (g *Git) SwitchCreate(ctx context.Context, worktree fspath.Abs, b branch.Name) error {
	_, _, err := run(ctx, "-C", worktree.String(), "switch", "-c", b.String())
	return err
}

// Dirtiness は未コミットの変更と、origin のどこにも無いコミットの数を返す。
func (g *Git) Dirtiness(ctx context.Context, worktree fspath.Abs) (task.Dirtiness, error) {
	status, _, err := run(ctx, "-C", worktree.String(), "status", "--porcelain")
	if err != nil {
		return task.Dirtiness{}, err
	}
	uncommitted := []string{}
	for _, line := range strings.Split(status, "\n") {
		if line != "" {
			uncommitted = append(uncommitted, line)
		}
	}
	count, _, err := run(ctx, "-C", worktree.String(), "rev-list", "--count", "HEAD", "--not", "--remotes="+remote)
	if err != nil {
		return task.Dirtiness{}, err
	}
	unpushed, err := strconv.Atoi(strings.TrimSpace(count))
	if err != nil {
		return task.Dirtiness{}, fmt.Errorf("git rev-list --count: unexpected output %q: %w", count, err)
	}
	return task.Dirtiness{Uncommitted: uncommitted, Unpushed: unpushed}, nil
}

func (g *Git) RemoveWorktree(ctx context.Context, repoDir, path fspath.Abs, force bool) error {
	args := []string{"-C", repoDir.String(), "worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	_, _, err := run(ctx, append(args, path.String())...)
	return err
}

// DeleteBranchIfMerged は b が origin/<base> に取り込み済みのときだけ b を消し、消したかを返す。
func (g *Git) DeleteBranchIfMerged(ctx context.Context, repoDir fspath.Abs, b, base branch.Name) (bool, error) {
	if b == base {
		return false, nil
	}
	// タグなど同名の ref と取り違えないよう、完全な ref 名で比べる
	_, code, err := run(ctx, "-C", repoDir.String(), "merge-base", "--is-ancestor", "refs/heads/"+b.String(), "refs/remotes/"+remote+"/"+base.String())
	switch {
	case err == nil:
	case code == 1:
		return false, nil
	default:
		return false, err
	}
	if _, _, err := run(ctx, "-C", repoDir.String(), "branch", "-D", b.String()); err != nil {
		return false, err
	}
	return true, nil
}
