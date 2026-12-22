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

// requireBranchFree は repoDirs のどの本体にも、ブランチ b がローカルにも origin にも無いことを確かめる。fetch はしない。
func (s *Service) requireBranchFree(ctx context.Context, b branch.Name, repoDirs []fspath.Abs) error {
	for _, dir := range repoDirs {
		exists, err := s.d.Git.BranchExists(ctx, dir, b)
		if err != nil {
			return err
		}
		if exists {
			return fmt.Errorf("%w: 同じ名前のブランチが %s にすでにあります: %s", domain.ErrConflict, dir, b)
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
	dirs := []fspath.Abs{a.RepoDir}
	if t.Branch.IsZero() {
		dirs = t.RepoDirs()
	}
	if err := s.requireBranchFree(ctx, name, dirs); err != nil {
		return branch.Name{}, err
	}
	if err := s.d.Git.SwitchCreate(ctx, a.Worktree, name); err != nil {
		return branch.Name{}, err
	}
	if _, err := s.d.Tasks.Update(ctx, id, func(cur task.Task) (task.Task, error) { return cur.GiveBranch(caller, name) }); err != nil {
		return branch.Name{}, errors.Join(err, s.undoCut(context.WithoutCancel(ctx), a, name))
	}
	s.d.Publisher.Publish(app.TaskChanged{Task: id})
	return name, nil
}

// undoCut は a の worktree を origin/<base> の detached に戻し、切ったばかりのブランチ b を消す(同じ名前でやり直せるように)。
// 作業は失わない: 未コミットの変更とぶつかれば Detach が失敗して何も変えず、コミットがあれば DeleteBranchIfMerged がブランチを残す。
func (s *Service) undoCut(ctx context.Context, a agent.Agent, b branch.Name) error {
	err := s.d.Git.Detach(ctx, a.Worktree, a.Base)
	_, derr := s.d.Git.DeleteBranchIfMerged(ctx, a.RepoDir, b, a.Base)
	return errors.Join(err, derr)
}
