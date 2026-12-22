package filestore

import (
	"context"
	"fmt"
	"slices"

	appworkspace "github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

var _ appworkspace.Repository = (*WorkspaceRepository)(nil)

type workspaceRow struct {
	Name  string   `json:"name"`
	Dir   string   `json:"dir"`
	Repos []string `json:"repos"`
}

func newWorkspaceRow(w workspace.Workspace) workspaceRow {
	repos := make([]string, 0, len(w.Repos))
	for _, r := range w.Repos {
		repos = append(repos, r.String())
	}
	return workspaceRow{Name: w.Name.String(), Dir: w.Dir.String(), Repos: repos}
}

func (r workspaceRow) toDomain() (workspace.Workspace, error) {
	name, err := workspace.NewName(r.Name)
	if err != nil {
		return workspace.Workspace{}, err
	}
	dir, err := fspath.NewAbs(r.Dir)
	if err != nil {
		return workspace.Workspace{}, err
	}
	repos := make([]repo.Path, 0, len(r.Repos))
	for _, raw := range r.Repos {
		p, err := repo.NewPath(raw)
		if err != nil {
			return workspace.Workspace{}, err
		}
		repos = append(repos, p)
	}
	return workspace.Open(name, dir, repos), nil
}

// corrupt は検証に失敗した行のエラーを作る。ErrNotFound と取り違えないよう %v で包む。
func corrupt(what string, err error) error {
	return fmt.Errorf("state.json の%sが壊れています: %v", what, err)
}

// WorkspaceRepository は app/workspace.Repository の実装。
type WorkspaceRepository struct {
	store *Store
}

func (r *WorkspaceRepository) List(_ context.Context) ([]workspace.Workspace, error) {
	out := []workspace.Workspace{}
	err := r.store.view(func(st stateRow) error {
		for _, row := range st.Workspaces {
			w, err := row.toDomain()
			if err != nil {
				return corrupt("ワークスペース "+row.Name, err)
			}
			out = append(out, w)
		}
		return nil
	})
	return out, err
}

func (r *WorkspaceRepository) Find(_ context.Context, name workspace.Name) (workspace.Workspace, error) {
	var found workspace.Workspace
	err := r.store.view(func(st stateRow) error {
		for _, row := range st.Workspaces {
			if row.Name != name.String() {
				continue
			}
			w, err := row.toDomain()
			if err != nil {
				return corrupt("ワークスペース "+row.Name, err)
			}
			found = w
			return nil
		}
		return fmt.Errorf("%w: workspace %s", domain.ErrNotFound, name)
	})
	return found, err
}

func (r *WorkspaceRepository) Save(_ context.Context, w workspace.Workspace) error {
	row := newWorkspaceRow(w)
	return r.store.update(func(st *stateRow) {
		for i := range st.Workspaces {
			if st.Workspaces[i].Name == row.Name {
				st.Workspaces[i] = row
				return
			}
		}
		st.Workspaces = append(st.Workspaces, row)
	})
}

func (r *WorkspaceRepository) Delete(_ context.Context, name workspace.Name) error {
	return r.store.tryUpdate(func(st *stateRow) error {
		i := slices.IndexFunc(st.Workspaces, func(row workspaceRow) bool { return row.Name == name.String() })
		if i < 0 {
			return fmt.Errorf("%w: workspace %s", domain.ErrNotFound, name)
		}
		st.Workspaces = slices.Delete(st.Workspaces, i, i+1)
		return nil
	})
}

func (r *WorkspaceRepository) Imported(_ context.Context) (bool, error) {
	var done bool
	err := r.store.view(func(st stateRow) error {
		done = st.Imported
		return nil
	})
	return done, err
}

func (r *WorkspaceRepository) MarkImported(_ context.Context) error {
	return r.store.update(func(st *stateRow) { st.Imported = true })
}
