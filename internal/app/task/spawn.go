package task

import (
	"context"
	"errors"
	"fmt"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// Spawn は ref(チェックアウトの名前かリポのフルパス)のリポにエージェントを 1 体増やして保存し、TaskChanged を発行する。
// プロセスは起動しない。
// proposed はブランチ名(渡していなければゼロ値)。まだ決まっていないタスクは、ここで決めて保存する(task.Task.ResolveBranch)。
// 保存の前に失敗したら、そこまでに作ったもの(worktree とブランチ)を片づけてから返す。
func (s *Service) Spawn(ctx context.Context, id task.ID, ref string, proposed branch.Name) (agent.Agent, error) {
	// 同時に呼ばれると同じチェックアウトや同じ -2 を選び合い、負けた側の後始末が勝った側の worktree を消すので、直列にする
	s.mu.Lock()
	defer s.mu.Unlock()
	t, err := s.d.Tasks.Find(ctx, id)
	if err != nil {
		return agent.Agent{}, err
	}
	c, err := t.FindCheckout(ref)
	if err != nil {
		return agent.Agent{}, err
	}
	name, err := t.ResolveBranch(proposed)
	if err != nil {
		return agent.Agent{}, err
	}
	// 名前を決めるときだけ確かめる。決まったあとは、自分たちが作ったブランチがある
	if t.Branch.IsZero() {
		if err := s.requireBranchFree(ctx, name, t.RepoDirs(), hintRename); err != nil {
			return agent.Agent{}, err
		}
	}
	plan, err := t.PlanSpawn(c, name)
	if err != nil {
		return agent.Agent{}, err
	}
	a, err := s.spawn(ctx, id, name, plan)
	if err != nil {
		return agent.Agent{}, err
	}
	s.d.Publisher.Publish(app.TaskChanged{Task: id})
	return a, nil
}

// spawn は plan の worktree とブランチを用意し、エージェントをタスクに足して保存する。
// タスクのブランチ名 name も同じ保存で決める(失敗したら決まらないまま残る)。
func (s *Service) spawn(ctx context.Context, id task.ID, name branch.Name, plan task.SpawnPlan) (agent.Agent, error) {
	c := plan.Checkout
	if plan.NewWorktree {
		if err := s.addSpawnWorktree(ctx, plan); err != nil {
			return agent.Agent{}, err
		}
	}
	if err := s.d.Git.SwitchCreate(ctx, plan.Worktree, plan.Branch); err != nil {
		return agent.Agent{}, errors.Join(err, s.rollback(context.WithoutCancel(ctx), plan, false))
	}
	a := agent.New(s.d.NewAgentID(), plan.Name, c.Repo, c.RepoDir, plan.Worktree, plan.Branch, c.Base)
	if _, err := s.d.Tasks.Update(ctx, id, func(cur task.Task) (task.Task, error) { return cur.WithBranch(name).AddAgent(a) }); err != nil {
		return agent.Agent{}, errors.Join(err, s.rollback(context.WithoutCancel(ctx), plan, true))
	}
	return a, nil
}

// addSpawnWorktree は plan の worktree を detached で作る。plan のブランチがもうあれば ErrConflict。
func (s *Service) addSpawnWorktree(ctx context.Context, plan task.SpawnPlan) error {
	c := plan.Checkout
	exists, err := s.d.Git.BranchExists(ctx, c.RepoDir, plan.Branch)
	if err != nil {
		return err
	}
	if exists {
		return fmt.Errorf("%w: 同じ名前のブランチがすでにあります: %s", domain.ErrConflict, plan.Branch)
	}
	return s.d.Git.AddDetachedWorktree(ctx, c.RepoDir, plan.Worktree, c.Base)
}

// rollback は spawn が作ったものを片づける。新しい worktree は消し、使い回したチェックアウトは誰も使っていない元の形
// (origin/<base> の detached)に戻す。branched なら、作ったばかりのブランチも消す(同じ名前でやり直せるように)。
// 作ったばかりのブランチにはコミットが無く base に取り込み済みなので、DeleteBranchIfMerged が利用者の変更を消すことはない。
func (s *Service) rollback(ctx context.Context, plan task.SpawnPlan, branched bool) error {
	c := plan.Checkout
	var errs []error
	switch {
	case plan.NewWorktree:
		errs = append(errs, s.d.Git.RemoveWorktree(ctx, c.RepoDir, plan.Worktree, true))
	case branched:
		errs = append(errs, s.d.Git.Detach(ctx, plan.Worktree, c.Base))
	}
	if branched {
		_, err := s.d.Git.DeleteBranchIfMerged(ctx, c.RepoDir, plan.Branch, c.Base)
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}
