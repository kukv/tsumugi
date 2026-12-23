package task

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// Git は git と gh の操作。実装は infra/git に置く。
type Git interface {
	Fetch(ctx context.Context, repoDir fspath.Abs) error
	// DefaultBranch はデフォルトブランチを返す。分からなければ domain.ErrNotFound。
	DefaultBranch(ctx context.Context, repoDir fspath.Abs) (branch.Name, error)
	RemoteBranches(ctx context.Context, repoDir fspath.Abs) ([]branch.Name, error)
	BranchExists(ctx context.Context, repoDir fspath.Abs, b branch.Name) (bool, error)
	AddDetachedWorktree(ctx context.Context, repoDir, path fspath.Abs, base branch.Name) error
	SwitchCreate(ctx context.Context, worktree fspath.Abs, b branch.Name) error
	// UndoSwitchCreate は worktree で切ったばかりの b を取り消す。HEAD のコミットとファイルは動かさず、b だけを消す。
	// worktree が b にいなければ、何も変えずにエラーを返す。
	UndoSwitchCreate(ctx context.Context, worktree fspath.Abs, b branch.Name) error
	// Detach は worktree を origin/<base> の detached に戻す。誰も使っていないチェックアウトの SwitchCreate を取り消すときに使う。
	Detach(ctx context.Context, worktree fspath.Abs, base branch.Name) error
	Dirtiness(ctx context.Context, worktree fspath.Abs) (task.Dirtiness, error)
	// BranchDirtiness は worktree が無いときの Dirtiness。未コミットは無しとし、b のコミットのうち origin に無いものを数える。
	// b が無ければ 0。
	BranchDirtiness(ctx context.Context, repoDir fspath.Abs, b branch.Name) (task.Dirtiness, error)
	RemoveWorktree(ctx context.Context, repoDir, path fspath.Abs, force bool) error
	// PruneWorktrees はディレクトリが無くなった worktree の登録を消す(git worktree prune)。
	PruneWorktrees(ctx context.Context, repoDir fspath.Abs) error
	// DeleteBranchIfMerged は b が base に取り込み済みのときだけ消し、消したかを返す。worktree を先に消しておく。
	DeleteBranchIfMerged(ctx context.Context, repoDir fspath.Abs, b, base branch.Name) (bool, error)
}
