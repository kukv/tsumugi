// Package workspacedir はワークスペースのディレクトリ(~/dev/workspaces/<名前>)を扱う infra。
package workspacedir

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	appworkspace "github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Dirs は Root の直下をワークスペースとして扱う。
type Dirs struct {
	Root, GhqRoot fspath.Abs
}

var (
	_ appsettings.Dirs  = Dirs{}
	_ appworkspace.Dirs = Dirs{}
	_ apptask.Dirs      = Dirs{}
)

// Scan は Root 直下の各ディレクトリをワークスペースとして返す。
// 中のシンボリックリンクの実パスが GhqRoot の実パスの下にあれば、そのリポジトリを Repos に入れる。
// 中を読めないディレクトリは、ログに残して飛ばす(1 つのために起動を止めない)。
func (d Dirs) Scan(_ context.Context) ([]workspace.Workspace, error) {
	workspaces := []workspace.Workspace{}
	entries, err := os.ReadDir(d.Root.String())
	if errors.Is(err, fs.ErrNotExist) {
		return workspaces, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read workspaces root: %w", err)
	}
	ghqReal, err := filepath.EvalSymlinks(d.GhqRoot.String())
	hasGhq := err == nil
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("resolve ghq root: %w", err)
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		name, err := workspace.NewName(e.Name())
		if err != nil {
			continue
		}
		dir := d.Root.Join(e.Name())
		var repos []repo.Path // GhqRoot が無ければ Repos は空
		if hasGhq {
			if repos, err = scanRepos(dir, ghqReal); err != nil {
				slog.Warn("ワークスペースのディレクトリを読めないので飛ばします", "dir", dir.String(), "err", err)
				continue
			}
		}
		workspaces = append(workspaces, workspace.Open(name, dir, repos))
	}
	return workspaces, nil
}

func scanRepos(dir fspath.Abs, ghqReal string) ([]repo.Path, error) {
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
		rel, err := filepath.Rel(ghqReal, realPath)
		if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			continue
		}
		if p, err := repo.NewPath(realPath); err == nil {
			repos = append(repos, p)
		}
	}
	return repos, nil
}

// Create はワークスペースのディレクトリを作る。すでにあれば ErrConflict を返す。
func (d Dirs) Create(_ context.Context, name workspace.Name) (fspath.Abs, error) {
	if err := os.MkdirAll(d.Root.String(), 0o750); err != nil {
		return fspath.Abs{}, fmt.Errorf("create workspaces root: %w", err)
	}
	dir := d.Root.Join(name.String())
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
