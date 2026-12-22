package task

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/kukv/tsumugi/internal/app"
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
	// Retire はプロセスを止め、以後の Send と Deliver を断る(閉じる途中のタスクのプロセスを起こさないため)。
	Retire(ctx context.Context, id agent.ID) error
	// Reinstate は Retire で断っていたのをやめる。
	Reinstate(id agent.ID)
}

// StatusReader はエージェントの手元の状態を返す。実装は session.Manager。
type StatusReader interface {
	Status(id agent.ID) agent.Status
}

// errNoGhq は ghq が見つからず、リポの本体を引けないことを表す。
var errNoGhq = fmt.Errorf("%w: ghq が見つからないため、リポジトリを扱えません", domain.ErrConflict)

// ErrAgentInTerminal はターミナルで操作中のエージェントがいるタスクを閉じようとしたことを表す。
var ErrAgentInTerminal = fmt.Errorf("%w: ターミナルで操作中のエージェントがあるため閉じられません", domain.ErrConflict)

// TimelineDeleter はエージェントの記録を消す。
type TimelineDeleter interface {
	Delete(ctx context.Context, id agent.ID) error
}

// OutboxDeleter はエージェントの溜め置きのメッセージを消す。
type OutboxDeleter interface {
	Delete(ctx context.Context, id agent.ID) error
}

// Dirs はディレクトリの操作。app で os を直接呼ばず、ここを通す。実装は infra/workspacedir に置く。
type Dirs interface {
	Exists(ctx context.Context, dir fspath.Abs) (bool, error)
	RemoveAll(ctx context.Context, dir fspath.Abs) error
}

// NeedBaseError は Repo のデフォルトブランチが分からず、利用者に選んでもらう必要があることを表す。
type NeedBaseError struct {
	Repo       repo.Path
	Candidates []branch.Name
}

func (e *NeedBaseError) Error() string {
	return fmt.Sprintf("%s のデフォルトブランチを選んでください", e.Repo)
}

func (e *NeedBaseError) Unwrap() error { return domain.ErrConflict }

// FetchFailedError は選んだリポのうち、git fetch に失敗したリポと、その理由を表す。
type FetchFailedError struct {
	Repos  []repo.Path
	Causes []error // Repos と同じ順の、git fetch の失敗
}

func (e *FetchFailedError) Error() string {
	parts := make([]string, 0, len(e.Repos))
	for i, r := range e.Repos {
		parts = append(parts, fmt.Sprintf("%s（%v）", r, e.Causes[i]))
	}
	return "次のリポジトリを取得できませんでした: " + strings.Join(parts, ", ")
}

func (e *FetchFailedError) Unwrap() error { return domain.ErrConflict }

type CreateInput struct {
	Workspace workspace.Name
	Name      branch.Name
	Repos     []RepoChoice
}

// RepoChoice はタスクを作るときと昇格するときに選んだリポ。
type RepoChoice struct {
	Repo repo.Path
	Base branch.Name // IsZero なら自動(デフォルトブランチ)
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
	Outbox     OutboxDeleter
	Publisher  app.Publisher
	NewTaskID  func() task.ID
	NewAgentID func() agent.ID
}

// Service はタスクのユースケース。
type Service struct {
	d Deps
	// mu は Spawn と CutBranch と Close と Promote を直列にする(閉じている途中に、Retire していないエージェントや worktree が増えないように)。
	mu sync.Mutex
}

func NewService(d Deps) *Service { return &Service{d: d} }

func (s *Service) List(ctx context.Context) ([]task.Task, error) {
	return s.d.Tasks.List(ctx)
}

// Rename はタスクの表示名を title にして保存し、TaskChanged を発行する。ゼロ値の title は表示名を消す。
func (s *Service) Rename(ctx context.Context, id task.ID, title task.Title) error {
	if _, err := s.d.Tasks.Update(ctx, id, func(cur task.Task) (task.Task, error) { return cur.Rename(title), nil }); err != nil {
		return err
	}
	s.d.Publisher.Publish(app.TaskChanged{Task: id})
	return nil
}

// Create はタスクを作る。リポが 1 つならソロ、2 つ以上ならオーケストレーターのいるタスクにする。
// worktree を作り始めたあとに失敗したら、作ったものを片づけてからエラーを返す。
func (s *Service) Create(ctx context.Context, in CreateInput) (task.Task, error) {
	if len(in.Repos) == 0 {
		return task.Task{}, fmt.Errorf("%w: リポジトリを 1 つ以上選んでください", domain.ErrValidation)
	}
	if s.d.GhqRoot.IsZero() {
		return task.Task{}, errNoGhq
	}
	ws, err := s.d.Workspaces.Find(ctx, in.Workspace)
	if err != nil {
		return task.Task{}, err
	}
	picks, err := s.pick(ctx, in.Repos)
	if err != nil {
		return task.Task{}, err
	}
	if err := s.requireBranchFree(ctx, in.Name, repoDirs(picks)); err != nil {
		return task.Task{}, err
	}
	taskDir := task.DirFor(ws, in.Name)
	taken, err := s.d.Dirs.Exists(ctx, taskDir)
	if err != nil {
		return task.Task{}, err
	}
	if taken {
		return task.Task{}, fmt.Errorf("%w: 同じ名前のタスクのディレクトリがすでにあります: %s", domain.ErrConflict, taskDir)
	}
	cs, err := task.PlanCheckouts(taskDir, picks)
	if err != nil {
		return task.Task{}, err
	}
	if err := s.addWorktrees(ctx, cs, taskDir); err != nil {
		return task.Task{}, err
	}
	t, branched, err := s.createTask(ctx, ws, in.Name, cs)
	if err != nil {
		cctx := context.WithoutCancel(ctx)
		err = errors.Join(err, s.cleanup(cctx, cs, taskDir))
		if branched {
			// worktree を消したあとで、作ったばかりのブランチを消す(同じ名前でやり直せるように)。
			// コミットが無く base に取り込み済みなので、DeleteBranchIfMerged が利用者の変更を消すことはない
			_, derr := s.d.Git.DeleteBranchIfMerged(cctx, cs[0].RepoDir, in.Name, cs[0].Base)
			err = errors.Join(err, derr)
		}
		return task.Task{}, err
	}
	return t, nil
}

// pick は選んだリポを全部 fetch し、base を決める。
func (s *Service) pick(ctx context.Context, repos []RepoChoice) ([]task.Pick, error) {
	picks := make([]task.Pick, 0, len(repos))
	for _, c := range repos {
		picks = append(picks, task.Pick{Repo: c.Repo, RepoDir: s.d.GhqRoot.Join(c.Repo.String()), Base: c.Base})
	}
	if err := s.fetchAll(ctx, picks); err != nil {
		return nil, err
	}
	for i, p := range picks {
		base, err := s.resolveBase(ctx, p.Repo, p.RepoDir, p.Base)
		if err != nil {
			return nil, err
		}
		picks[i].Base = base
	}
	return picks, nil
}

// repoDirs は picks の本体を順に返す。
func repoDirs(picks []task.Pick) []fspath.Abs {
	dirs := make([]fspath.Abs, 0, len(picks))
	for _, p := range picks {
		dirs = append(dirs, p.RepoDir)
	}
	return dirs
}

// fetchAll は全部のリポを fetch し、失敗したリポを理由ごと全部集めて FetchFailedError で返す。
// 取り消されたときは、利用者に見せる失敗ではないので ctx のエラーをそのまま返す。
func (s *Service) fetchAll(ctx context.Context, picks []task.Pick) error {
	ff := &FetchFailedError{}
	for _, p := range picks {
		if err := s.d.Git.Fetch(ctx, p.RepoDir); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			ff.Repos = append(ff.Repos, p.Repo)
			ff.Causes = append(ff.Causes, err)
		}
	}
	if len(ff.Repos) > 0 {
		return ff
	}
	return nil
}

// addWorktrees はチェックアウトごとに detached の worktree を作る。途中で失敗したら、作った分とタスクのディレクトリを消す。
func (s *Service) addWorktrees(ctx context.Context, cs []task.Checkout, taskDir fspath.Abs) error {
	for i, c := range cs {
		if err := s.d.Git.AddDetachedWorktree(ctx, c.RepoDir, c.Worktree, c.Base); err != nil {
			// git が親のディレクトリだけ作って失敗することがあるので、再試行できるよう消す
			return errors.Join(err, s.cleanup(context.WithoutCancel(ctx), cs[:i], taskDir))
		}
	}
	return nil
}

// resolveBase は base を決める。指定がなければデフォルトブランチを引き、分からなければ候補を添えて NeedBaseError を返す。
func (s *Service) resolveBase(ctx context.Context, r repo.Path, repoDir fspath.Abs, base branch.Name) (branch.Name, error) {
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
	return branch.Name{}, &NeedBaseError{Repo: r, Candidates: candidates}
}

// createTask はタスクを組んで保存する。リポが 1 つならソロで、worktree にタスク名のブランチを作ってエージェントを 1 体置く。
// 2 つ以上ならオーケストレーターだけを置き、エージェントはオーケストレーターの依頼(Spawn)で増やす。
// branched は、タスク名のブランチを作ったか(失敗したときに、そのブランチを片づけるため)。
func (s *Service) createTask(ctx context.Context, ws workspace.Workspace, name branch.Name, cs []task.Checkout) (task.Task, bool, error) {
	var t task.Task
	branched := false
	if len(cs) == 1 {
		c := cs[0]
		if err := s.d.Git.SwitchCreate(ctx, c.Worktree, name); err != nil {
			return task.Task{}, false, err
		}
		branched = true
		a := agent.New(s.d.NewAgentID(), c.Name, c.Repo, c.RepoDir, c.Worktree, name, c.Base)
		t = task.CreateSolo(s.d.NewTaskID(), ws, name, a)
	} else {
		o := agent.NewOrchestrator(s.d.NewAgentID(), task.DirFor(ws, name))
		t = task.CreateOrchestrated(s.d.NewTaskID(), ws, name, o, cs)
	}
	if err := s.d.Tasks.Save(ctx, t); err != nil {
		return task.Task{}, branched, err
	}
	return t, false, nil
}

// cleanup は作った worktree をそれぞれの本体から消し、タスクのディレクトリを消す。
func (s *Service) cleanup(ctx context.Context, cs []task.Checkout, taskDir fspath.Abs) error {
	errs := make([]error, 0, len(cs)+1)
	for _, c := range cs {
		errs = append(errs, s.d.Git.RemoveWorktree(ctx, c.RepoDir, c.Worktree, true))
	}
	errs = append(errs, s.d.Dirs.RemoveAll(ctx, taskDir))
	return errors.Join(errs...)
}

// dirtiness は worktree ごとの未コミット・未 push を返す。worktree のディレクトリが無ければ、ブランチのコミットだけで数える。
// 誰も使っていないチェックアウトは detached で、ブランチに未 push のコミットが無いので、ディレクトリが無ければ clean とする。
func (s *Service) dirtiness(ctx context.Context, t task.Task) (map[fspath.Abs]task.Dirtiness, error) {
	ws := t.Worktrees()
	d := make(map[fspath.Abs]task.Dirtiness, len(ws))
	for _, w := range ws {
		present, err := s.d.Dirs.Exists(ctx, w.Dir)
		if err != nil {
			return nil, err
		}
		var dirt task.Dirtiness
		switch {
		case present:
			dirt, err = s.d.Git.Dirtiness(ctx, w.Dir)
		case !w.Branch.IsZero():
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

// Close はタスクを閉じる。ターミナルで操作中のメンバーがいるか、未コミット・未 push があれば、何も消さずに ErrConflict を返す。
// 途中で失敗しても、もう一度呼べば残りを片づけられる(消えた worktree とブランチは消し済みとして進む)。
// 全員を引退させたあとでタスクを消すまでに失敗したときは、もう一度閉じるよう伝えるエラー(ErrConflict と元のエラーを包む)を返す。
func (s *Service) Close(ctx context.Context, id task.ID) error {
	// 途中の Spawn が終わってから読み、閉じ終わるまで Spawn を待たせる
	s.mu.Lock()
	defer s.mu.Unlock()
	t, err := s.d.Tasks.Find(ctx, id)
	if err != nil {
		return err
	}
	if err := s.requireNoTerminal(t); err != nil {
		return err
	}
	if err := s.requireClosable(ctx, t); err != nil {
		return err
	}
	if err := s.retire(ctx, t); err != nil {
		return err
	}
	if err := s.dismantle(ctx, t); err != nil {
		// 全員を引退させたまま止まり、もう一度閉じるまで誰にも送れないので、それを伝える
		return fmt.Errorf("%w: 途中で止まりました。もう一度閉じてください: %w", domain.ErrConflict, err)
	}
	for _, a := range t.Members() {
		if err := s.d.Timeline.Delete(ctx, a.ID); err != nil {
			return err
		}
		if err := s.d.Outbox.Delete(ctx, a.ID); err != nil {
			return err
		}
	}
	return nil
}

// dismantle は worktree とタスクのディレクトリ、取り込み済みのブランチを消し、タスクを消す。
func (s *Service) dismantle(ctx context.Context, t task.Task) error {
	for _, w := range t.Worktrees() {
		if err := s.removeWorktree(ctx, w); err != nil {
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
	return s.d.Tasks.Delete(ctx, t.ID)
}

// requireNoTerminal はターミナルで操作中のメンバーがいれば ErrAgentInTerminal を返す。
func (s *Service) requireNoTerminal(t task.Task) error {
	for _, a := range t.Members() {
		if s.d.Statuses.Status(a.ID).IsTerminal() {
			return ErrAgentInTerminal
		}
	}
	return nil
}

// retire はメンバー全員を Retire で止め(閉じる途中に届いたメッセージでプロセスを起こさないため)、止めたあとにもう一度閉じられるか確かめる。
// 閉じるのをやめるときは、全員を Reinstate してから返す。
func (s *Service) retire(ctx context.Context, t task.Task) error {
	members := t.Members()
	var err error
	for _, a := range members {
		if err = s.d.Stopper.Retire(ctx, a.ID); err != nil {
			break
		}
	}
	if err == nil {
		// 最初の確かめから Retire までのあいだに、ターミナルで開かれたかもしれない(Retire のあとは開けない)
		err = s.requireNoTerminal(t)
	}
	if err == nil {
		// 止まる直前にエージェントが書いたファイルを force で消さないよう、止めてからもう一度確かめる
		err = s.requireClosable(ctx, t)
	}
	if err != nil {
		for _, a := range members {
			s.d.Stopper.Reinstate(a.ID)
		}
	}
	return err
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
func (s *Service) removeWorktree(ctx context.Context, w task.Worktree) error {
	present, err := s.d.Dirs.Exists(ctx, w.Dir)
	if err != nil {
		return err
	}
	if !present {
		return s.d.Git.PruneWorktrees(ctx, w.RepoDir)
	}
	return s.d.Git.RemoveWorktree(ctx, w.RepoDir, w.Dir, true)
}
