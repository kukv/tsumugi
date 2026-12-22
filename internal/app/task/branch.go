package task

import (
	"context"
	"errors"
	"fmt"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// requireBranchFree の hint。エージェントが道具の結果として読む。
const (
	hintRename = "。別の名前で呼び直してください"
	hintFixed  = "。このタスクのブランチ名は決まっているので、利用者に知らせてください"
)

// requireBranchFree は repoDirs のどの本体にも、ブランチ b がローカルにも origin にも無いことを確かめる。fetch はしない。
// hint は断る文の終わりに付ける、次にすること(付けないなら空)。
func (s *Service) requireBranchFree(ctx context.Context, b branch.Name, repoDirs []fspath.Abs, hint string) error {
	for _, dir := range repoDirs {
		exists, err := s.d.Git.BranchExists(ctx, dir, b)
		if err != nil {
			return err
		}
		if exists {
			return fmt.Errorf("%w: 同じ名前のブランチが %s にすでにあります: %s%s", domain.ErrConflict, dir, b, hint)
		}
	}
	return nil
}

// CutBranch はまだブランチの無いエージェント caller の worktree にブランチを切り、保存して TaskChanged を発行し、切った名前を返す。
// タスクのブランチ名がまだ決まっていなければ proposed に決める(task.Task.ResolveBranch)。未コミットの変更はそのまま残る。
func (s *Service) CutBranch(ctx context.Context, id task.ID, caller agent.ID, proposed branch.Name) (branch.Name, error) {
	// Spawn や Promote と名前を決め合わず、Close の途中で切らないよう、直列にする
	s.mu.Lock()
	defer s.mu.Unlock()
	t, err := s.d.Tasks.Find(ctx, id)
	if err != nil {
		return branch.Name{}, err
	}
	a, err := t.Unbranched(caller)
	if err != nil {
		return branch.Name{}, err
	}
	name, err := t.ResolveBranch(proposed)
	if err != nil {
		return branch.Name{}, err
	}
	// 決まったあとは、ほかのリポに自分たちが作ったブランチがあるので、自分のリポだけを確かめる
	dirs, hint := []fspath.Abs{a.RepoDir}, hintFixed
	if t.Branch.IsZero() {
		dirs, hint = t.RepoDirs(), hintRename
	}
	if err := s.requireBranchFree(ctx, name, dirs, hint); err != nil {
		return branch.Name{}, err
	}
	if err := s.d.Git.SwitchCreate(ctx, a.Worktree, name); err != nil {
		return branch.Name{}, err
	}
	if _, err := s.d.Tasks.Update(ctx, id, func(cur task.Task) (task.Task, error) { return cur.GiveBranch(caller, name) }); err != nil {
		// エージェントが使っている worktree なので、コミットとファイルを動かさずに、切ったブランチだけを取り消す
		return branch.Name{}, errors.Join(err, s.d.Git.UndoSwitchCreate(context.WithoutCancel(ctx), a.Worktree, name))
	}
	s.d.Publisher.Publish(app.TaskChanged{Task: id})
	return name, nil
}
