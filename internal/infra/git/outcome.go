package git

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/outcome"
)

// pushTimeout は git push を待つ上限。pre-push フックが走ることがあるので長くとる。
const pushTimeout = 5 * time.Minute

// Changes は origin/<base> から b までのコミット済みの差分と、worktree の未コミットのファイルを数える。fetch はしない。
func (g *Git) Changes(ctx context.Context, worktree fspath.Abs, b, base branch.Name) (outcome.Changes, error) {
	// --shortstat の文を読むので、翻訳されないようにする
	stat, _, err := runEnv(ctx, []string{"LC_ALL=C"}, "-C", worktree.String(), "diff", "--no-ext-diff", "--shortstat",
		"refs/remotes/"+remote+"/"+base.String()+"...refs/heads/"+b.String())
	if err != nil {
		return outcome.Changes{}, err
	}
	c, err := parseShortstat(stat)
	if err != nil {
		return outcome.Changes{}, err
	}
	if c.Commits, err = revListCount(ctx, worktree, aheadRange(b, base)); err != nil {
		return outcome.Changes{}, err
	}
	uncommitted, err := uncommittedFiles(ctx, worktree)
	if err != nil {
		return outcome.Changes{}, err
	}
	c.Uncommitted = len(uncommitted)
	return c, nil
}

// CommitSubjects は origin/<base> より進んだコミットの件名を、古い順に返す。
func (g *Git) CommitSubjects(ctx context.Context, worktree fspath.Abs, b, base branch.Name) ([]string, error) {
	out, _, err := run(ctx, "-C", worktree.String(), "log", "--no-show-signature", "--reverse", "--format=%s", aheadRange(b, base))
	if err != nil {
		return nil, err
	}
	if out == "" {
		return []string{}, nil
	}
	return strings.Split(strings.TrimSuffix(out, "\n"), "\n"), nil
}

// Push は force せずに b を origin の同じ名前へ送る。失敗は domain.ErrConflict で包み、git の理由を残す。
func (g *Git) Push(ctx context.Context, worktree fspath.Abs, b branch.Name) error {
	ctx, cancel := context.WithTimeout(ctx, pushTimeout)
	defer cancel()
	ref := "refs/heads/" + b.String()
	_, _, err := run(ctx, "-C", worktree.String(), "push", "-u", remote, ref+":"+ref)
	if err == nil {
		return nil
	}
	// ctx が切れて止めたときの git のエラーは「signal: killed」だけなので、理由を足す
	if ctxErr := ctx.Err(); ctxErr != nil {
		return fmt.Errorf("%w: push が時間切れか取り消しで止まりました(%w): %w", domain.ErrConflict, ctxErr, err)
	}
	return fmt.Errorf("%w: %w", domain.ErrConflict, err)
}

// aheadRange は b のコミットのうち origin/<base> に無いものの範囲。
func aheadRange(b, base branch.Name) string {
	return "refs/remotes/" + remote + "/" + base.String() + "..refs/heads/" + b.String()
}

// parseShortstat は「 2 files changed, 3 insertions(+), 1 deletion(-)」の形を読む。
// 差分が無ければ空で、増えた行と減った行は片方だけのこともある。
func parseShortstat(s string) (outcome.Changes, error) {
	var c outcome.Changes
	s = strings.TrimSpace(s)
	if s == "" {
		return c, nil
	}
	for _, part := range strings.Split(s, ", ") {
		num, kind, _ := strings.Cut(part, " ")
		n, err := strconv.Atoi(num)
		switch {
		case err == nil && strings.HasPrefix(kind, "file"):
			c.Files = n
		case err == nil && strings.HasPrefix(kind, "insertion"):
			c.Added = n
		case err == nil && strings.HasPrefix(kind, "deletion"):
			c.Deleted = n
		default:
			return outcome.Changes{}, fmt.Errorf("git diff --shortstat: unexpected output %q", s)
		}
	}
	return c, nil
}
