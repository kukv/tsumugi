// Package workspacedir はワークスペースのディレクトリ(<ワークスペースの置き場所>/<名前>)を扱う infra。
package workspacedir

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"

	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	appworkspace "github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Dirs は、引数で渡す置き場所の直下をワークスペースとして扱う。
type Dirs struct{}

var (
	_ appsettings.Dirs  = Dirs{}
	_ appworkspace.Dirs = Dirs{}
	_ apptask.Dirs      = Dirs{}
)

// Scan は root 直下の各ディレクトリをワークスペースとして返す。root が無ければ空。
// 中のシンボリックリンクの実パスが、repoRoots のどれかの実パスの下にあれば、そのリポジトリを Repos に入れる。
// .git(ディレクトリでもファイルでも)を持つディレクトリはリポジトリなので、ワークスペースにしない。
// 無い置き場所は飛ばす。中を読めないディレクトリは、ログに残して飛ばす(1 つのために起動を止めない)。
func (d Dirs) Scan(_ context.Context, root fspath.Abs, repoRoots []fspath.Abs) ([]workspace.Workspace, error) {
	workspaces := []workspace.Workspace{}
	entries, err := os.ReadDir(root.String())
	if errors.Is(err, fs.ErrNotExist) {
		return workspaces, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read workspaces root: %w", err)
	}
	reals := make([]string, 0, len(repoRoots))
	for _, r := range repoRoots {
		resolved, err := filepath.EvalSymlinks(r.String())
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("resolve repo root %s: %w", r, err)
		}
		reals = append(reals, resolved)
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		name, err := workspace.NewName(e.Name())
		if err != nil {
			continue
		}
		dir := root.Join(e.Name())
		if _, err := os.Lstat(filepath.Join(dir.String(), ".git")); err == nil {
			continue
		}
		repos, err := scanRepos(dir, reals)
		if err != nil {
			slog.Warn("ワークスペースのディレクトリを読めないので飛ばします", "dir", dir.String(), "err", err)
			continue
		}
		workspaces = append(workspaces, workspace.Open(name, dir, repos))
	}
	return workspaces, nil
}

func scanRepos(dir fspath.Abs, repoRoots []string) ([]repo.Path, error) {
	entries, err := os.ReadDir(dir.String())
	if err != nil {
		return nil, fmt.Errorf("read workspace %s: %w", dir, err)
	}
	repos := []repo.Path{}
	for _, e := range entries {
		if e.Type()&fs.ModeSymlink == 0 {
			continue
		}
		realPath, err := filepath.EvalSymlinks(filepath.Join(dir.String(), e.Name()))
		if err != nil {
			continue // リンク切れは無視する
		}
		if !slices.ContainsFunc(repoRoots, func(root string) bool { return under(root, realPath) }) {
			continue
		}
		if p, err := repo.NewPath(realPath); err == nil {
			repos = append(repos, p)
		}
	}
	return repos, nil
}

// under は p が root そのものではなく、root の下にあるかを返す。
func under(root, p string) bool {
	rel, err := filepath.Rel(root, p)
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// Create は root の下にワークスペースのディレクトリを作る。すでにあれば ErrConflict を返す。
func (d Dirs) Create(_ context.Context, root fspath.Abs, name workspace.Name) (fspath.Abs, error) {
	if err := os.MkdirAll(root.String(), 0o750); err != nil {
		return fspath.Abs{}, fmt.Errorf("create workspaces root: %w", err)
	}
	dir := root.Join(name.String())
	if err := os.Mkdir(dir.String(), 0o750); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fspath.Abs{}, fmt.Errorf("%w: 同じ名前のワークスペースのディレクトリがすでにあります: %s", domain.ErrConflict, dir)
		}
		return fspath.Abs{}, fmt.Errorf("create workspace dir: %w", err)
	}
	return dir, nil
}

func (d Dirs) Exists(_ context.Context, dir fspath.Abs) (bool, error) {
	_, err := os.Stat(dir.String())
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("stat %s: %w", dir, err)
	}
	return true, nil
}

func (d Dirs) RemoveAll(_ context.Context, dir fspath.Abs) error {
	if err := os.RemoveAll(dir.String()); err != nil {
		return fmt.Errorf("remove %s: %w", dir, err)
	}
	return nil
}

// RemoveIfOnlyLinks は dir の中が、シンボリックリンクと空の tasks/ だけのときに dir を消して true を返す。
// ふつうのファイルや中身のある tasks/ などがあれば、何も消さずに false を返す。dir が無ければ true。
// リンクはリンクだけを消し、行き先はたどらない。dir そのものがリンクなら、中を見ずに false を返す。
func (d Dirs) RemoveIfOnlyLinks(_ context.Context, dir fspath.Abs) (bool, error) {
	info, err := os.Lstat(dir.String())
	if errors.Is(err, fs.ErrNotExist) {
		return true, nil
	}
	if err != nil {
		return false, fmt.Errorf("lstat %s: %w", dir, err)
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return false, nil
	}
	entries, err := os.ReadDir(dir.String())
	if err != nil {
		return false, fmt.Errorf("read %s: %w", dir, err)
	}
	// 先に全部を調べ、消してよいと分かってから消す。
	var toRemove []string
	for _, e := range entries {
		path := filepath.Join(dir.String(), e.Name())
		info, err := os.Lstat(path)
		if err != nil {
			return false, fmt.Errorf("lstat %s: %w", path, err)
		}
		switch {
		case info.Mode()&fs.ModeSymlink != 0:
			toRemove = append(toRemove, path)
		case info.IsDir() && e.Name() == "tasks":
			inner, err := os.ReadDir(path)
			if err != nil {
				return false, fmt.Errorf("read %s: %w", path, err)
			}
			if len(inner) > 0 {
				return false, nil
			}
			toRemove = append(toRemove, path)
		default:
			return false, nil
		}
	}
	toRemove = append(toRemove, dir.String())
	for _, p := range toRemove {
		if err := os.Remove(p); err != nil {
			return false, fmt.Errorf("remove %s: %w", p, err)
		}
	}
	return true, nil
}

// EnsureDir は dir を無ければ作る。作れないときは、理由を画面に出せるよう ErrConflict で包む。
func (d Dirs) EnsureDir(_ context.Context, dir fspath.Abs) error {
	if err := os.MkdirAll(dir.String(), 0o750); err != nil {
		return fmt.Errorf("%w: ディレクトリを作れません: %w", domain.ErrConflict, err)
	}
	return nil
}
