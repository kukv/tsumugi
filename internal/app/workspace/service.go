package workspace

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Dirs はワークスペースのディレクトリの操作。実装は infra/workspacedir に置く。
type Dirs interface {
	// Scan は既存のディレクトリをワークスペースとして返す。
	Scan(ctx context.Context) ([]workspace.Workspace, error)
	// Create は name のディレクトリを作る。すでにあれば domain.ErrConflict。
	Create(ctx context.Context, name workspace.Name) (fspath.Abs, error)
	// RemoveIfOnlyLinks は dir の中がシンボリックリンクと空の tasks/ だけなら dir を消して true を返す。
	// ほかのファイルがあれば何も消さず false を返す。dir が無ければ true。リンクの行き先は消さない。
	RemoveIfOnlyLinks(ctx context.Context, dir fspath.Abs) (bool, error)
}

// TaskLister はタスクの一覧。ワークスペースを閉じてよいかの判定に使う。
type TaskLister interface {
	List(ctx context.Context) ([]task.Task, error)
}

// Ghq は ghq が持つリポジトリの一覧。実装は infra/ghq に置く。
type Ghq interface {
	List(ctx context.Context) ([]repo.Path, error)
}

// Service はワークスペースのユースケース。
type Service struct {
	repo Repository
	dirs Dirs
	ghq  Ghq
	ts   TaskLister
}

func NewService(r Repository, d Dirs, g Ghq, ts TaskLister) *Service {
	return &Service{repo: r, dirs: d, ghq: g, ts: ts}
}

// ImportOnce は初回だけ、既存のディレクトリをワークスペースとして取り込む。取り込み済みなら何もしない。
func (s *Service) ImportOnce(ctx context.Context) error {
	done, err := s.repo.Imported(ctx)
	if err != nil {
		return err
	}
	if done {
		return nil
	}
	found, err := s.dirs.Scan(ctx)
	if err != nil {
		return err
	}
	for _, w := range found {
		if err := s.repo.Save(ctx, w); err != nil {
			return err
		}
	}
	return s.repo.MarkImported(ctx)
}

func (s *Service) List(ctx context.Context) ([]workspace.Workspace, error) {
	return s.repo.List(ctx)
}

// Create はディレクトリを作り、空のワークスペースとして保存する。
func (s *Service) Create(ctx context.Context, name workspace.Name) (workspace.Workspace, error) {
	dir, err := s.dirs.Create(ctx, name)
	if err != nil {
		return workspace.Workspace{}, err
	}
	w := workspace.Open(name, dir, nil)
	if err := s.repo.Save(ctx, w); err != nil {
		return workspace.Workspace{}, err
	}
	return w, nil
}

// Repos は ghq のリポジトリを返す。
func (s *Service) Repos(ctx context.Context) ([]repo.Path, error) {
	return s.ghq.List(ctx)
}

// Find は name のワークスペースを返す。なければ domain.ErrNotFound。
func (s *Service) Find(ctx context.Context, name workspace.Name) (workspace.Workspace, error) {
	return s.repo.Find(ctx, name)
}

// Close はワークスペースを閉じる。タスクが残っていれば ErrConflict。
// removeDir のとき、ディレクトリの中がリンクだけなら消す。ほかのファイルがあれば残し、dirKept を true にする。
// ディレクトリの削除に失敗したときは記録を消さずにエラーを返す(閉じ直せるように)。
func (s *Service) Close(ctx context.Context, name workspace.Name, removeDir bool) (dirKept bool, err error) {
	w, err := s.repo.Find(ctx, name)
	if err != nil {
		return false, err
	}
	ts, err := s.ts.List(ctx)
	if err != nil {
		return false, err
	}
	if err := task.RequireNoTasksIn(name, ts); err != nil {
		return false, err
	}
	if removeDir {
		removed, err := s.dirs.RemoveIfOnlyLinks(ctx, w.Dir)
		if err != nil {
			return false, err
		}
		dirKept = !removed
	}
	if err := s.repo.Delete(ctx, name); err != nil {
		return false, err
	}
	return dirKept, nil
}
