// Package workspacetest は app/workspace のテスト用のインメモリのフェイク。
package workspacetest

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

// Repository は workspace.Repository のインメモリ実装。
type Repository struct {
	Items        []workspace.Workspace
	ImportedFlag bool
}

func (r *Repository) List(context.Context) ([]workspace.Workspace, error) {
	return append([]workspace.Workspace{}, r.Items...), nil
}

func (r *Repository) Find(_ context.Context, name workspace.Name) (workspace.Workspace, error) {
	for _, w := range r.Items {
		if w.Name == name {
			return w, nil
		}
	}
	return workspace.Workspace{}, fmt.Errorf("%w: workspace %s", domain.ErrNotFound, name)
}

func (r *Repository) Save(_ context.Context, w workspace.Workspace) error {
	for i, it := range r.Items {
		if it.Name == w.Name {
			r.Items[i] = w
			return nil
		}
	}
	r.Items = append(r.Items, w)
	return nil
}

func (r *Repository) Delete(_ context.Context, name workspace.Name) error {
	for i, w := range r.Items {
		if w.Name == name {
			r.Items = append(r.Items[:i], r.Items[i+1:]...)
			return nil
		}
	}
	return fmt.Errorf("%w: workspace %s", domain.ErrNotFound, name)
}

func (r *Repository) Imported(context.Context) (bool, error) { return r.ImportedFlag, nil }

func (r *Repository) MarkImported(context.Context) error {
	r.ImportedFlag = true
	return nil
}

// Dirs は workspace.Dirs のフェイク。
type Dirs struct {
	Found       []workspace.Workspace
	CreateErr   error
	ScanCalls   int
	ScanRoots   []fspath.Abs   // Scan に渡された root
	ScanRepos   [][]fspath.Abs // Scan に渡された repoRoots
	CreateCalls []workspace.Name
	CreateRoots []fspath.Abs // Create に渡された root

	// OnlyLinks は RemoveIfOnlyLinks が返す値(true なら消せた)。
	OnlyLinks   bool
	RemoveErr   error
	RemoveCalls int
	RemovedDirs []fspath.Abs
}

func (d *Dirs) Scan(_ context.Context, root fspath.Abs, repoRoots []fspath.Abs) ([]workspace.Workspace, error) {
	d.ScanCalls++
	d.ScanRoots = append(d.ScanRoots, root)
	d.ScanRepos = append(d.ScanRepos, repoRoots)
	return d.Found, nil
}

// Create は root の下の name のパスを返す。
func (d *Dirs) Create(_ context.Context, root fspath.Abs, name workspace.Name) (fspath.Abs, error) {
	d.CreateCalls = append(d.CreateCalls, name)
	d.CreateRoots = append(d.CreateRoots, root)
	if d.CreateErr != nil {
		return fspath.Abs{}, d.CreateErr
	}
	return root.Join(name.String()), nil
}

func (d *Dirs) RemoveIfOnlyLinks(_ context.Context, dir fspath.Abs) (bool, error) {
	d.RemoveCalls++
	if d.RemoveErr != nil {
		return false, d.RemoveErr
	}
	if d.OnlyLinks {
		d.RemovedDirs = append(d.RemovedDirs, dir)
	}
	return d.OnlyLinks, nil
}

// Tasks は workspace.TaskLister のフェイク。
type Tasks struct {
	Items []task.Task
}

func (t *Tasks) List(context.Context) ([]task.Task, error) {
	return append([]task.Task{}, t.Items...), nil
}

// RepoScanner は workspace.RepoScanner のフェイク。
type RepoScanner struct {
	Candidates []repo.Candidate
	Calls      int
	Roots      []fspath.Abs // 最後の Scan に渡された roots
	Skip       fspath.Abs   // 最後の Scan に渡された skip
}

func (r *RepoScanner) Scan(_ context.Context, roots []fspath.Abs, skip fspath.Abs) ([]repo.Candidate, error) {
	r.Calls++
	r.Roots, r.Skip = roots, skip
	return append([]repo.Candidate{}, r.Candidates...), nil
}

// Settings は workspace.SettingsReader のフェイク。
type Settings struct {
	Value settings.Settings
	Err   error // Load が返すエラー
}

func (s *Settings) Load(context.Context) (settings.Settings, error) { return s.Value, s.Err }
