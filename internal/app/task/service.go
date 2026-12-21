package task

import (
	"context"
	"errors"
	"fmt"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// WorkspaceFinder はワークスペースを名前で引く。
type WorkspaceFinder interface {
	Find(ctx context.Context, name workspace.Name) (workspace.Workspace, error)
}

// Stopper はエージェントのプロセスを止める。実装は session.Manager。
type Stopper interface {
	Stop(ctx context.Context, id agent.ID) error
}

// StatusReader はエージェントの手元の状態を返す。実装は session.Manager。
type StatusReader interface {
	Status(id agent.ID) agent.Status
}

// ErrAgentInTerminal はターミナルで操作中のエージェントがいるタスクを閉じようとしたことを表す。
var ErrAgentInTerminal = fmt.Errorf("%w: ターミナルで操作中のエージェントがあるため閉じられません", domain.ErrConflict)

// TimelineDeleter はエージェントの記録を消す。
type TimelineDeleter interface {
	Delete(ctx context.Context, id agent.ID) error
}

// Dirs はディレクトリの操作。app で os を直接呼ばず、ここを通す。実装は infra/workspacedir に置く。
type Dirs interface {
	Exists(ctx context.Context, dir fspath.Abs) (bool, error)
	RemoveAll(ctx context.Context, dir fspath.Abs) error
}

// NeedBaseError はデフォルトブランチが分からず、利用者に選んでもらう必要があることを表す。
type NeedBaseError struct {
	Candidates []branch.Name
}

func (e *NeedBaseError) Error() string { return "デフォルトブランチを選んでください" }

func (e *NeedBaseError) Unwrap() error { return domain.ErrConflict }

type CreateInput struct {
	Workspace workspace.Name
	Name      branch.Name
	Repo      repo.Path
	Base      branch.Name // IsZero なら自動(デフォルトブランチ)
}

type Deps struct {
	Tasks      Repository
	Workspaces WorkspaceFinder
	Git        Git
	Dirs       Dirs
	GhqRoot    fspath.Abs // IsZero なら ghq が見つからなかった。Create は ErrConflict を返す
	Stopper    Stopper
	Statuses   StatusReader
	Timeline   TimelineDeleter
	NewTaskID  func() task.ID
	NewAgentID func() agent.ID
}

// Service はタスクのユースケース。
type Service struct {
	d Deps
}

func NewService(d Deps) *Service { return &Service{d: d} }

func (s *Service) List(ctx context.Context) ([]task.Task, error) {
	return s.d.Tasks.List(ctx)
}

// Create はソロのタスクを作る。worktree を作ったあとに失敗したら、作ったものを片づけてからエラーを返す。
func (s *Service) Create(ctx context.Context, in CreateInput) (task.Task, error) {
	if s.d.GhqRoot.IsZero() {
		return task.Task{}, fmt.Errorf("%w: ghq が見つからないため、タスクを作れません", domain.ErrConflict)
	}
	ws, err := s.d.Workspaces.Find(ctx, in.Workspace)
	if err != nil {
		return task.Task{}, err
	}
	repoDir := s.d.GhqRoot.Join(in.Repo.String())
	if err := s.d.Git.Fetch(ctx, repoDir); err != nil {
		// 素通しすると internal になって理由が見えないので、例外として理由を添えて ErrConflict に包む
		return task.Task{}, fmt.Errorf("%w: git fetch に失敗しました。ネットワークとリモートを確かめてください: %v", domain.ErrConflict, err)
	}
	base, err := s.resolveBase(ctx, repoDir, in.Base)
	if err != nil {
		return task.Task{}, err
	}
	exists, err := s.d.Git.BranchExists(ctx, repoDir, in.Name)
	if err != nil {
		return task.Task{}, err
	}
	if exists {
		return task.Task{}, fmt.Errorf("%w: 同じ名前のブランチがすでにあります: %s", domain.ErrConflict, in.Name)
	}
	taskDir := task.DirFor(ws, in.Name)
	taken, err := s.d.Dirs.Exists(ctx, taskDir)
	if err != nil {
		return task.Task{}, err
	}
	if taken {
		return task.Task{}, fmt.Errorf("%w: 同じ名前のタスクのディレクトリがすでにあります: %s", domain.ErrConflict, taskDir)
	}
	agentName, err := agent.NewName(in.Repo.Name())
	if err != nil {
		return task.Task{}, err
	}
	worktree := taskDir.Join(in.Repo.Name())
	if err := s.d.Git.AddDetachedWorktree(ctx, repoDir, worktree, base); err != nil {
		// git が親のディレクトリだけ作って失敗することがあるので、再試行できるよう消す
		return task.Task{}, errors.Join(err, s.d.Dirs.RemoveAll(context.WithoutCancel(ctx), taskDir))
	}
	t, err := s.createTask(ctx, ws, in, agentName, repoDir, worktree, base)
	if err != nil {
		return task.Task{}, errors.Join(err, s.cleanup(context.WithoutCancel(ctx), repoDir, worktree, taskDir))
	}
	return t, nil
}

// resolveBase は base を決める。指定がなければデフォルトブランチを引き、分からなければ候補を添えて NeedBaseError を返す。
func (s *Service) resolveBase(ctx context.Context, repoDir fspath.Abs, base branch.Name) (branch.Name, error) {
	if !base.IsZero() {
		return base, nil
	}
	def, err := s.d.Git.DefaultBranch(ctx, repoDir)
	if err == nil {
		return def, nil
	}
	if !errors.Is(err, domain.ErrNotFound) {
		return branch.Name{}, err
	}
	candidates, err := s.d.Git.RemoteBranches(ctx, repoDir)
	if err != nil {
		return branch.Name{}, err
	}
	return branch.Name{}, &NeedBaseError{Candidates: candidates}
}

func (s *Service) createTask(ctx context.Context, ws workspace.Workspace, in CreateInput, name agent.Name, repoDir, worktree fspath.Abs, base branch.Name) (task.Task, error) {
	if err := s.d.Git.SwitchCreate(ctx, worktree, in.Name); err != nil {
		return task.Task{}, err
	}
	a := agent.New(s.d.NewAgentID(), name, in.Repo, repoDir, worktree, in.Name, base)
	t := task.CreateSolo(s.d.NewTaskID(), ws, in.Name, a)
	if err := s.d.Tasks.Save(ctx, t); err != nil {
		return task.Task{}, err
	}
	return t, nil
}

func (s *Service) cleanup(ctx context.Context, repoDir, worktree, taskDir fspath.Abs) error {
	return errors.Join(
		s.d.Git.RemoveWorktree(ctx, repoDir, worktree, true),
		s.d.Dirs.RemoveAll(ctx, taskDir),
	)
}

// dirtiness は worktree ごとの未コミット・未 push を返す。worktree のディレクトリが無ければ、ブランチのコミットだけで数える。
func (s *Service) dirtiness(ctx context.Context, t task.Task) (map[fspath.Abs]task.Dirtiness, error) {
	ws := t.Worktrees()
	d := make(map[fspath.Abs]task.Dirtiness, len(ws))
	for _, w := range ws {
		present, err := s.d.Dirs.Exists(ctx, w.Dir)
		if err != nil {
			return nil, err
		}
		var dirt task.Dirtiness
		if present {
			dirt, err = s.d.Git.Dirtiness(ctx, w.Dir)
		} else {
			dirt, err = s.d.Git.BranchDirtiness(ctx, w.RepoDir, w.Branch)
		}
		if err != nil {
			return nil, err
		}
		d[w.Dir] = dirt
	}
	return d, nil
}

// CheckClose はタスクを閉じるのを妨げる worktree を返す。
func (s *Service) CheckClose(ctx context.Context, id task.ID) ([]task.Blocker, error) {
	t, err := s.d.Tasks.Find(ctx, id)
	if err != nil {
		return nil, err
	}
	d, err := s.dirtiness(ctx, t)
	if err != nil {
		return nil, err
	}
	return t.Blockers(d), nil
}

// Close はタスクを閉じる。ターミナルで操作中のエージェントがいるか、未コミット・未 push があれば、何も消さずに ErrConflict を返す。
// 途中で失敗しても、もう一度呼べば残りを片づけられる(消えた worktree とブランチは消し済みとして進む)。
func (s *Service) Close(ctx context.Context, id task.ID) error {
	t, err := s.d.Tasks.Find(ctx, id)
	if err != nil {
		return err
	}
	for _, a := range t.Agents {
		if s.d.Statuses.Status(a.ID).IsTerminal() {
			return ErrAgentInTerminal
		}
	}
	if err := s.requireClosable(ctx, t); err != nil {
		return err
	}
	for _, a := range t.Agents {
		if err := s.d.Stopper.Stop(ctx, a.ID); err != nil {
			return err
		}
	}
	// 止まる直前にエージェントが書いたファイルを force で消さないよう、止めてからもう一度確かめる
	if err := s.requireClosable(ctx, t); err != nil {
		return err
	}
	for _, a := range t.Agents {
		if err := s.removeWorktree(ctx, a); err != nil {
			return err
		}
	}
	if err := s.d.Dirs.RemoveAll(ctx, t.Dir); err != nil {
		return err
	}
	for _, a := range t.Agents {
		if _, err := s.d.Git.DeleteBranchIfMerged(ctx, a.RepoDir, a.Branch, a.Base); err != nil {
			return err
		}
	}
	if err := s.d.Tasks.Delete(ctx, t.ID); err != nil {
		return err
	}
	for _, a := range t.Agents {
		if err := s.d.Timeline.Delete(ctx, a.ID); err != nil {
			return err
		}
	}
	return nil
}

// requireClosable は今の未コミット・未 push を調べ、あれば ErrConflict を返す。
func (s *Service) requireClosable(ctx context.Context, t task.Task) error {
	d, err := s.dirtiness(ctx, t)
	if err != nil {
		return err
	}
	return t.RequireClosable(d)
}

// removeWorktree は worktree を消す。止めたあとの RequireClosable を通ったあとなので、サブモジュールがあっても消せるよう force で消す。
// ディレクトリがすでに無ければ、残った登録を prune で消す(登録が残るとブランチを消せないため)。
func (s *Service) removeWorktree(ctx context.Context, a agent.Agent) error {
	present, err := s.d.Dirs.Exists(ctx, a.Worktree)
	if err != nil {
		return err
	}
	if !present {
		return s.d.Git.PruneWorktrees(ctx, a.RepoDir)
	}
	return s.d.Git.RemoveWorktree(ctx, a.RepoDir, a.Worktree, true)
}
