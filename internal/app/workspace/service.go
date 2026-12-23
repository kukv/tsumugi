package workspace

import (
	"context"
	"fmt"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Dirs はワークスペースのディレクトリの操作。実装は infra/workspacedir に置く。
type Dirs interface {
	// Scan は root の下の既存のディレクトリをワークスペースとして返す。
	// 中のリンクのうち、repoRoots のどれかの下を指すものをリポジトリとして入れる。
	Scan(ctx context.Context, root fspath.Abs, repoRoots []fspath.Abs) ([]workspace.Workspace, error)
	// Create は root の下に name のディレクトリを作る。すでにあれば domain.ErrConflict。
	Create(ctx context.Context, root fspath.Abs, name workspace.Name) (fspath.Abs, error)
	// RemoveIfOnlyLinks は dir の中がシンボリックリンクと空の tasks/ だけなら dir を消して true を返す。
	// ほかのファイルがあれば何も消さず false を返す。dir が無ければ true。リンクの行き先は消さない。
	RemoveIfOnlyLinks(ctx context.Context, dir fspath.Abs) (bool, error)
}

// TaskLister はタスクの一覧。ワークスペースを閉じてよいかの判定に使う。
type TaskLister interface {
	List(ctx context.Context) ([]task.Task, error)
}

// RepoScanner はリポジトリの置き場所の下のリポジトリを探す。実装は infra/reposcan に置く。
type RepoScanner interface {
	// Scan は roots の下のリポジトリを返す。skip の下には入らない。
	Scan(ctx context.Context, roots []fspath.Abs, skip fspath.Abs) ([]repo.Candidate, error)
}

// SettingsReader は保存した設定を読む。
type SettingsReader interface {
	Load(ctx context.Context) (settings.Settings, error)
}

// ErrNotReady は置き場所が決まる前にワークスペースを作ろうとしたときのエラー。
var ErrNotReady = fmt.Errorf("%w: 先にリポジトリとワークスペースの置き場所を決めてください", domain.ErrConflict)

// Service はワークスペースのユースケース。
type Service struct {
	repo  Repository
	dirs  Dirs
	repos RepoScanner
	st    SettingsReader
	ts    TaskLister
}

func NewService(r Repository, d Dirs, rs RepoScanner, st SettingsReader, ts TaskLister) *Service {
	return &Service{repo: r, dirs: d, repos: rs, st: st, ts: ts}
}

// ImportOnce は初回だけ、既存のディレクトリをワークスペースとして取り込む。取り込み済みなら何もしない。
// 置き場所が決まっていなければ何もせず、取り込み済みにもしない(決まったあとの呼び出しで取り込む)。
func (s *Service) ImportOnce(ctx context.Context) error {
	done, err := s.repo.Imported(ctx)
	if err != nil {
		return err
	}
	if done {
		return nil
	}
	st, err := s.st.Load(ctx)
	if err != nil {
		return err
	}
	if !st.Ready() {
		return nil
	}
	found, err := s.dirs.Scan(ctx, st.Locations.WorkspaceRoot, st.Locations.RepoRoots)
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

// Create はワークスペースの置き場所の下にディレクトリを作り、空のワークスペースとして保存する。
// 置き場所が決まっていなければ ErrNotReady。
func (s *Service) Create(ctx context.Context, name workspace.Name) (workspace.Workspace, error) {
	st, err := s.st.Load(ctx)
	if err != nil {
		return workspace.Workspace{}, err
	}
	if !st.Ready() {
		return workspace.Workspace{}, ErrNotReady
	}
	dir, err := s.dirs.Create(ctx, st.Locations.WorkspaceRoot, name)
	if err != nil {
		return workspace.Workspace{}, err
	}
	w := workspace.Open(name, dir, nil)
	if err := s.repo.Save(ctx, w); err != nil {
		return workspace.Workspace{}, err
	}
	return w, nil
}

// Repos はリポジトリの置き場所の下で見つかったリポジトリを返す。ワークスペースの置き場所の下は探さない。
// 置き場所が決まっていなければ空。
func (s *Service) Repos(ctx context.Context) ([]repo.Candidate, error) {
	st, err := s.st.Load(ctx)
	if err != nil {
		return nil, err
	}
	if !st.Ready() {
		return []repo.Candidate{}, nil
	}
	return s.repos.Scan(ctx, st.Locations.RepoRoots, st.Locations.WorkspaceRoot)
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
