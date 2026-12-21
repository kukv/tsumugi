package filestore

import (
	"context"
	"fmt"
	"slices"

	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

var _ apptask.Repository = (*TaskRepository)(nil)

type taskRow struct {
	ID        string     `json:"id"`
	Workspace string     `json:"workspace"`
	Name      string     `json:"name"`
	Dir       string     `json:"dir"`
	Mode      string     `json:"mode"`
	Agents    []agentRow `json:"agents"`
}

type agentRow struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Repo      string `json:"repo"`
	RepoDir   string `json:"repoDir"`
	Worktree  string `json:"worktree"`
	Branch    string `json:"branch"`
	Base      string `json:"base"`
	SessionID string `json:"sessionId,omitempty"`
}

func newTaskRow(t task.Task) taskRow {
	agents := make([]agentRow, 0, len(t.Agents))
	for _, a := range t.Agents {
		row := agentRow{
			ID:       a.ID.String(),
			Name:     a.Name.String(),
			Repo:     a.Repo.String(),
			RepoDir:  a.RepoDir.String(),
			Worktree: a.Worktree.String(),
			Branch:   a.Branch.String(),
			Base:     a.Base.String(),
		}
		if sid, ok := a.Session(); ok {
			row.SessionID = sid.String()
		}
		agents = append(agents, row)
	}
	return taskRow{
		ID:        t.ID.String(),
		Workspace: t.Workspace.String(),
		Name:      t.Name.String(),
		Dir:       t.Dir.String(),
		Mode:      string(t.Mode),
		Agents:    agents,
	}
}

func (r taskRow) toDomain() (task.Task, error) {
	id, err := task.ParseID(r.ID)
	if err != nil {
		return task.Task{}, err
	}
	ws, err := workspace.NewName(r.Workspace)
	if err != nil {
		return task.Task{}, err
	}
	name, err := branch.NewName(r.Name)
	if err != nil {
		return task.Task{}, err
	}
	dir, err := fspath.NewAbs(r.Dir)
	if err != nil {
		return task.Task{}, err
	}
	mode, err := task.ParseMode(r.Mode)
	if err != nil {
		return task.Task{}, err
	}
	agents := make([]agent.Agent, 0, len(r.Agents))
	for _, ar := range r.Agents {
		a, err := ar.toDomain()
		if err != nil {
			return task.Task{}, err
		}
		agents = append(agents, a)
	}
	return task.Task{ID: id, Workspace: ws, Name: name, Dir: dir, Mode: mode, Agents: agents}, nil
}

func (r agentRow) toDomain() (agent.Agent, error) {
	id, err := agent.ParseID(r.ID)
	if err != nil {
		return agent.Agent{}, err
	}
	name, err := agent.NewName(r.Name)
	if err != nil {
		return agent.Agent{}, err
	}
	rp, err := repo.NewPath(r.Repo)
	if err != nil {
		return agent.Agent{}, err
	}
	repoDir, err := fspath.NewAbs(r.RepoDir)
	if err != nil {
		return agent.Agent{}, err
	}
	worktree, err := fspath.NewAbs(r.Worktree)
	if err != nil {
		return agent.Agent{}, err
	}
	br, err := branch.NewName(r.Branch)
	if err != nil {
		return agent.Agent{}, err
	}
	base, err := branch.NewName(r.Base)
	if err != nil {
		return agent.Agent{}, err
	}
	a := agent.New(id, name, rp, repoDir, worktree, br, base)
	if r.SessionID != "" {
		sid, err := agent.NewSessionID(r.SessionID)
		if err != nil {
			return agent.Agent{}, err
		}
		a = a.WithSession(sid)
	}
	return a, nil
}

// TaskRepository は app/task.Repository の実装。
type TaskRepository struct {
	store *Store
}

func (r *TaskRepository) List(_ context.Context) ([]task.Task, error) {
	out := []task.Task{}
	err := r.store.view(func(st stateRow) error {
		for _, row := range st.Tasks {
			t, err := row.toDomain()
			if err != nil {
				return corrupt("タスク "+row.ID, err)
			}
			out = append(out, t)
		}
		return nil
	})
	return out, err
}

func (r *TaskRepository) Find(_ context.Context, id task.ID) (task.Task, error) {
	return r.findRow(func(row taskRow) bool { return row.ID == id.String() },
		fmt.Errorf("%w: task %s", domain.ErrNotFound, id))
}

func (r *TaskRepository) FindByAgent(_ context.Context, id agent.ID) (task.Task, error) {
	return r.findRow(func(row taskRow) bool {
		return slices.ContainsFunc(row.Agents, func(a agentRow) bool { return a.ID == id.String() })
	}, fmt.Errorf("%w: agent %s", domain.ErrNotFound, id))
}

// findRow は match する最初の行をドメインの型に戻す。なければ notFound を返す。
func (r *TaskRepository) findRow(match func(taskRow) bool, notFound error) (task.Task, error) {
	var found task.Task
	err := r.store.view(func(st stateRow) error {
		for _, row := range st.Tasks {
			if !match(row) {
				continue
			}
			t, err := row.toDomain()
			if err != nil {
				return corrupt("タスク "+row.ID, err)
			}
			found = t
			return nil
		}
		return notFound
	})
	return found, err
}

func (r *TaskRepository) Save(_ context.Context, t task.Task) error {
	row := newTaskRow(t)
	return r.store.update(func(st *stateRow) {
		for i := range st.Tasks {
			if st.Tasks[i].ID == row.ID {
				st.Tasks[i] = row
				return
			}
		}
		st.Tasks = append(st.Tasks, row)
	})
}

func (r *TaskRepository) Delete(_ context.Context, id task.ID) error {
	return r.store.update(func(st *stateRow) {
		st.Tasks = slices.DeleteFunc(st.Tasks, func(row taskRow) bool { return row.ID == id.String() })
	})
}
