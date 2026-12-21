// Package workspacetest は app/workspace のテスト用のインメモリのフェイク。
package workspacetest

import (
	"context"
	"fmt"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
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

func (r *Repository) Imported(context.Context) (bool, error) { return r.ImportedFlag, nil }

func (r *Repository) MarkImported(context.Context) error {
	r.ImportedFlag = true
	return nil
}

// Dirs は workspace.Dirs のフェイク。
type Dirs struct {
	Found       []workspace.Workspace
	Root        fspath.Abs // Create が返すパスの親
	CreateErr   error
	ScanCalls   int
	CreateCalls []workspace.Name
}

func (d *Dirs) Scan(context.Context) ([]workspace.Workspace, error) {
	d.ScanCalls++
	return d.Found, nil
}

func (d *Dirs) Create(_ context.Context, name workspace.Name) (fspath.Abs, error) {
	d.CreateCalls = append(d.CreateCalls, name)
	if d.CreateErr != nil {
		return fspath.Abs{}, d.CreateErr
	}
	return d.Root.Join(name.String()), nil
}

// Ghq は workspace.Ghq のフェイク。
type Ghq struct {
	Repos []repo.Path
}

func (g Ghq) List(context.Context) ([]repo.Path, error) { return g.Repos, nil }
