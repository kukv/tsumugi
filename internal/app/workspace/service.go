package workspace

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Dirs はワークスペースのディレクトリの操作。実装は infra/workspacedir に置く。
type Dirs interface {
	// Scan は既存のディレクトリをワークスペースとして返す。
	Scan(ctx context.Context) ([]workspace.Workspace, error)
	// Create は name のディレクトリを作る。すでにあれば domain.ErrConflict。
	Create(ctx context.Context, name workspace.Name) (fspath.Abs, error)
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
}

func NewService(r Repository, d Dirs, g Ghq) *Service {
	return &Service{repo: r, dirs: d, ghq: g}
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
