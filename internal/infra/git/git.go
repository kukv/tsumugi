// Package git は git と gh のコマンドを呼ぶ infra。
package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
)

const (
	remote = "origin"
	// fetchTimeout は git fetch を待つ上限。ネットワークが詰まってもタスクの作成が終わるようにする。
	fetchTimeout = 60 * time.Second
	// waitDelay は git が終わったあと、子(ssh など)が受け継いだ出力が閉じられるのを待つ上限。
	waitDelay = 2 * time.Second
)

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
	return runEnv(ctx, nil, args...)
}

// runEnv は run に、このプロセスの環境変数へ足すものを渡せるようにしたもの。
func runEnv(ctx context.Context, env []string, args ...string) (stdout string, exitCode int, err error) {
	stdout, stderr, exitCode, err := execGit(ctx, env, args...)
	if err != nil {
		return stdout, exitCode, fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(stderr))
	}
	return stdout, 0, nil
}

// execGit は git を実行して、標準出力、標準エラー、終了コードをそのまま返す。
func execGit(ctx context.Context, env []string, args ...string) (stdout, stderr string, exitCode int, err error) {
	cmd := exec.CommandContext(ctx, "git", args...) //nolint:gosec // 引数は呼び出し側が固定のサブコマンドと値オブジェクトで組む
	// ctx が切れて git を止めても、子が出力を持ったままだと Wait が戻らないので上限を置く
	cmd.WaitDelay = waitDelay
	cmd.Env = append(os.Environ(), env...)
	var out, errOut bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errOut
	// ErrWaitDelay は git 自身は 0 で終わり、子が出力を持ったまま残ったとき。git の結果としては成功
	if err := cmd.Run(); err != nil && !errors.Is(err, exec.ErrWaitDelay) {
		code := -1
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		}
		return out.String(), errOut.String(), code, err
	}
	return out.String(), errOut.String(), 0, nil
}

func (g *Git) Fetch(ctx context.Context, repoDir fspath.Abs) error {
	ctx, cancel := context.WithTimeout(ctx, fetchTimeout)
	defer cancel()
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

// UndoSwitchCreate は worktree を今のコミットのまま detached にして、b を消す。
// HEAD が b と同じコミットを指したまま残るので、b を消してもコミットは失わない。
func (g *Git) UndoSwitchCreate(ctx context.Context, worktree fspath.Abs, b branch.Name) error {
	head, _, err := run(ctx, "-C", worktree.String(), "symbolic-ref", "HEAD")
	if err != nil {
		return err
	}
	if got := strings.TrimSpace(head); got != "refs/heads/"+b.String() {
		return fmt.Errorf("%s は %s ではなく %s にいるため、取り消せません", worktree, b, got)
	}
	if _, _, err := run(ctx, "-C", worktree.String(), "switch", "--detach"); err != nil {
		return err
	}
	_, _, err = run(ctx, "-C", worktree.String(), "branch", "-D", b.String())
	return err
}

// Detach は worktree を origin/<base> の detached に戻す(SwitchCreate で作ったブランチを外し、消せるようにする)。
func (g *Git) Detach(ctx context.Context, worktree fspath.Abs, base branch.Name) error {
	_, _, err := run(ctx, "-C", worktree.String(), "switch", "--detach", remote+"/"+base.String())
	return err
}

// Dirtiness は未コミットの変更と、origin のどこにも無いコミットの数を返す。
func (g *Git) Dirtiness(ctx context.Context, worktree fspath.Abs) (task.Dirtiness, error) {
	uncommitted, err := uncommittedFiles(ctx, worktree)
	if err != nil {
		return task.Dirtiness{}, err
	}
	unpushed, err := countUnpushed(ctx, worktree, "HEAD")
	if err != nil {
		return task.Dirtiness{}, err
	}
	return task.Dirtiness{Uncommitted: uncommitted, Unpushed: unpushed}, nil
}

// BranchDirtiness は worktree が無いときに、本体の checkout で b のコミットのうち origin のどこにも無いものを数える。
// 未コミットの変更は worktree と一緒に消えているので無しとする。b が無ければ 0。
func (g *Git) BranchDirtiness(ctx context.Context, repoDir fspath.Abs, b branch.Name) (task.Dirtiness, error) {
	exists, err := localBranchExists(ctx, repoDir, b)
	if err != nil || !exists {
		return task.Dirtiness{Uncommitted: []string{}}, err
	}
	unpushed, err := countUnpushed(ctx, repoDir, "refs/heads/"+b.String())
	if err != nil {
		return task.Dirtiness{}, err
	}
	return task.Dirtiness{Uncommitted: []string{}, Unpushed: unpushed}, nil
}

// uncommittedFiles は worktree の未コミットの変更を、git status --porcelain の行で返す。
// エージェントの git add や commit とぶつからないよう、index のロックを取らせない(取ると index の更新時刻を書き直す)。
func uncommittedFiles(ctx context.Context, worktree fspath.Abs) ([]string, error) {
	status, _, err := run(ctx, "--no-optional-locks", "-C", worktree.String(), "status", "--porcelain")
	if err != nil {
		return nil, err
	}
	files := []string{}
	for _, line := range strings.Split(status, "\n") {
		if line != "" {
			files = append(files, line)
		}
	}
	return files, nil
}

// countUnpushed は rev のコミットのうち、origin のどこにも無いものを数える。
func countUnpushed(ctx context.Context, dir fspath.Abs, rev string) (int, error) {
	return revListCount(ctx, dir, rev, "--not", "--remotes="+remote)
}

// revListCount は revs が指すコミットを数える。
func revListCount(ctx context.Context, dir fspath.Abs, revs ...string) (int, error) {
	count, _, err := run(ctx, append([]string{"-C", dir.String(), "rev-list", "--count"}, revs...)...)
	if err != nil {
		return 0, err
	}
	n, err := strconv.Atoi(strings.TrimSpace(count))
	if err != nil {
		return 0, fmt.Errorf("git rev-list --count: unexpected output %q: %w", count, err)
	}
	return n, nil
}

// localBranchExists はローカルにブランチがあるかを返す(origin は見ない)。
func localBranchExists(ctx context.Context, repoDir fspath.Abs, b branch.Name) (bool, error) {
	_, code, err := run(ctx, "-C", repoDir.String(), "show-ref", "--verify", "--quiet", "refs/heads/"+b.String())
	switch {
	case err == nil:
		return true, nil
	case code == 1:
		return false, nil
	default:
		return false, err
	}
}

func (g *Git) RemoveWorktree(ctx context.Context, repoDir, path fspath.Abs, force bool) error {
	args := []string{"-C", repoDir.String(), "worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	_, _, err := run(ctx, append(args, path.String())...)
	return err
}

// PruneWorktrees はディレクトリが無くなった worktree の登録を消す。.git/worktrees の登録だけを変え、本体のファイルとブランチには触れない。
func (g *Git) PruneWorktrees(ctx context.Context, repoDir fspath.Abs) error {
	_, _, err := run(ctx, "-C", repoDir.String(), "worktree", "prune")
	return err
}

// DeleteBranchIfMerged は b が origin/<base> に取り込み済みのときだけ b を消し、消したかを返す。
// b がすでに無ければ消し済みとして (false, nil) を返す。
func (g *Git) DeleteBranchIfMerged(ctx context.Context, repoDir fspath.Abs, b, base branch.Name) (bool, error) {
	if b == base {
		return false, nil
	}
	if exists, err := localBranchExists(ctx, repoDir, b); err != nil || !exists {
		return false, err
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
