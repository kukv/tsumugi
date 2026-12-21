package task

import (
	"context"
	"errors"
	"fmt"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// Spawn は ref(チェックアウトの名前かリポのフルパス)のリポにエージェントを 1 体増やして保存し、TaskChanged を発行する。
// プロセスは起動しない。保存の前に失敗したら、新しく作った worktree だけを消す(使い回したチェックアウトは消さない)。
func (s *Service) Spawn(ctx context.Context, id task.ID, ref string) (agent.Agent, error) {
	// 同時に呼ばれると同じチェックアウトや同じ -2 を選び合い、負けた側の後始末が勝った側の worktree を消すので、直列にする
	s.spawning.Lock()
	defer s.spawning.Unlock()
	t, err := s.d.Tasks.Find(ctx, id)
	if err != nil {
		return agent.Agent{}, err
	}
	c, err := t.FindCheckout(ref)
	if err != nil {
		return agent.Agent{}, err
	}
	plan, err := t.PlanSpawn(c)
	if err != nil {
		return agent.Agent{}, err
	}
	if plan.NewWorktree {
		if err := s.addSpawnWorktree(ctx, plan); err != nil {
			return agent.Agent{}, err
		}
	}
	a, err := s.addAgent(ctx, id, plan)
	if err != nil {
		if plan.NewWorktree {
			err = errors.Join(err, s.d.Git.RemoveWorktree(context.WithoutCancel(ctx), c.RepoDir, plan.Worktree, true))
		}
		return agent.Agent{}, err
	}
	s.d.Publisher.Publish(app.TaskChanged{Task: id})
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

// addAgent は plan の worktree にブランチを作り、エージェントをタスクに足して保存する。
func (s *Service) addAgent(ctx context.Context, id task.ID, plan task.SpawnPlan) (agent.Agent, error) {
	c := plan.Checkout
	if err := s.d.Git.SwitchCreate(ctx, plan.Worktree, plan.Branch); err != nil {
		return agent.Agent{}, err
	}
	a := agent.New(s.d.NewAgentID(), plan.Name, c.Repo, c.RepoDir, plan.Worktree, plan.Branch, c.Base)
	if _, err := s.d.Tasks.Update(ctx, id, func(cur task.Task) (task.Task, error) { return cur.AddAgent(a) }); err != nil {
		return agent.Agent{}, err
	}
	return a, nil
}
