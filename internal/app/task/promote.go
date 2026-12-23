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

// PromoteInput はソロのタスクを昇格するときの入力。Repos は足すリポで、0 個でもよい。
type PromoteInput struct {
	Task  task.ID
	Repos []RepoChoice
}

// Promote はソロのタスクに足すリポの worktree を作り、オーケストレーターのいるタスクにして保存し、TaskChanged を発行する。
// ソロのエージェントは止めず、その worktree にも触れない。プロセスは起動しない(引き継ぎは orchestration.Service が行う)。
// worktree を作り始めたあとに失敗したら、この呼び出しで作った worktree だけを消してから返す。
func (s *Service) Promote(ctx context.Context, in PromoteInput) (task.Task, error) {
	t, err := s.d.Tasks.Find(ctx, in.Task)
	if err != nil {
		return task.Task{}, err
	}
	// 時間のかかる fetch の前に断る
	if err := t.RequireSolo(); err != nil {
		return task.Task{}, err
	}
	if len(in.Repos) > 0 && s.d.GhqRoot.IsZero() {
		return task.Task{}, errNoGhq
	}
	// fetch が固まっても、ほかのタスクの Spawn と Close を止めないよう、mu の外で検査する
	picks, err := s.pick(ctx, in.Repos)
	if err != nil {
		return task.Task{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	// fetch のあいだに、ほかの昇格が通ったか、ソロのエージェントがブランチ名を決めたかもしれない
	t, err = s.d.Tasks.Find(ctx, in.Task)
	if err != nil {
		return task.Task{}, err
	}
	if err := t.RequireSolo(); err != nil {
		return task.Task{}, err
	}
	// 決まっていなければ、名前を決めるときに足したリポも含めて確かめる
	if !t.Branch.IsZero() {
		if err := s.requireBranchFree(ctx, t.Branch, repoDirs(picks), ""); err != nil {
			return task.Task{}, err
		}
	}
	cs, err := t.PlanAdded(picks)
	if err != nil {
		return task.Task{}, err
	}
	if err := s.requireVacant(ctx, cs); err != nil {
		return task.Task{}, err
	}
	if err := s.addAdded(ctx, cs); err != nil {
		return task.Task{}, err
	}
	o := agent.NewOrchestrator(s.d.NewAgentID(), t.Dir)
	got, err := s.d.Tasks.Update(ctx, t.ID, func(cur task.Task) (task.Task, error) { return cur.Promote(o, cs) })
	if err != nil {
		return task.Task{}, errors.Join(err, s.removeAdded(context.WithoutCancel(ctx), cs))
	}
	s.d.Publisher.Publish(app.TaskChanged{Task: t.ID})
	return got, nil
}

// requireVacant は足すリポの置き場所のディレクトリが、どれもまだ無いことを確かめる。
// 片付けで消すのは、ここで無いと確かめたディレクトリだけにする。
func (s *Service) requireVacant(ctx context.Context, cs []task.Checkout) error {
	for _, c := range cs {
		taken, err := s.d.Dirs.Exists(ctx, c.Worktree)
		if err != nil {
			return err
		}
		if taken {
			return fmt.Errorf("%w: 同じ名前のディレクトリがタスクの中にすでにあります: %s", domain.ErrConflict, c.Worktree)
		}
	}
	return nil
}

// addAdded は足すリポごとに detached の worktree を作る。途中で失敗したら、作った分を消す。
// 失敗したリポのディレクトリも消す(git が途中まで作って残すと、やり直すたびに「すでにある」で断られる。
// requireVacant で無いと確かめたディレクトリなので、消しても利用者のものは失わない)。
func (s *Service) addAdded(ctx context.Context, cs []task.Checkout) error {
	for i, c := range cs {
		if err := s.d.Git.AddDetachedWorktree(ctx, c.RepoDir, c.Worktree, c.Base); err != nil {
			cctx := context.WithoutCancel(ctx)
			return errors.Join(err, s.removeAdded(cctx, cs[:i]), s.d.Dirs.RemoveAll(cctx, c.Worktree))
		}
	}
	return nil
}

// removeAdded は昇格で作った worktree を本体から消し、それぞれのディレクトリを消す。
// タスクのディレクトリは消さない(ソロのエージェントの worktree と、その未コミットの変更が中にある)。
// そのため 2a の cleanup と addWorktrees はここから呼ばない。
func (s *Service) removeAdded(ctx context.Context, cs []task.Checkout) error {
	errs := make([]error, 0, 2*len(cs))
	for _, c := range cs {
		errs = append(errs, s.d.Git.RemoveWorktree(ctx, c.RepoDir, c.Worktree, true))
		errs = append(errs, s.d.Dirs.RemoveAll(ctx, c.Worktree))
	}
	return errors.Join(errs...)
}
