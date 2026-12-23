package filestore

import (
	"context"
	"fmt"
	"slices"

	"github.com/kukv/tsumugi/internal/app/session"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

var (
	_ apptask.Repository = (*TaskRepository)(nil)
	_ session.AgentStore = (*TaskRepository)(nil)
)

type taskRow struct {
	ID        string     `json:"id"`
	Workspace string     `json:"workspace"`
	Name      string     `json:"name"`
	Branch    string     `json:"branch,omitempty"`
	Title     string     `json:"title,omitempty"`
	Dir       string     `json:"dir"`
	Mode      string     `json:"mode"`
	Agents    []agentRow `json:"agents"`
	// Orchestrator と Checkouts はオーケストレーターのいるタスクだけが持つ(ソロは前段の形のまま)。
	Orchestrator *agentRow     `json:"orchestrator,omitempty"`
	Checkouts    []checkoutRow `json:"checkouts,omitempty"`
}

// agentRow の Role は前段の state.json には無い。読むときは必ず agent.ParseRole を通す(空はエージェント)。
type agentRow struct {
	ID        string `json:"id"`
	Role      string `json:"role,omitempty"`
	Name      string `json:"name"`
	Repo      string `json:"repo"`
	RepoDir   string `json:"repoDir"`
	Worktree  string `json:"worktree"`
	Branch    string `json:"branch"`
	Base      string `json:"base"`
	SessionID string `json:"sessionId,omitempty"`
	// InTerminal は前の版の state.json には無い(無ければ、開いていない)。
	InTerminal bool `json:"inTerminal,omitempty"`
}

type checkoutRow struct {
	Name     string `json:"name"`
	Repo     string `json:"repo"`
	RepoDir  string `json:"repoDir"`
	Worktree string `json:"worktree"`
	Base     string `json:"base"`
}

func newTaskRow(t task.Task) taskRow {
	agents := make([]agentRow, 0, len(t.Agents))
	for _, a := range t.Agents {
		agents = append(agents, newAgentRow(a))
	}
	row := taskRow{
		ID:        t.ID.String(),
		Workspace: t.Workspace.String(),
		Name:      t.Name.String(),
		Branch:    t.Branch.String(),
		Title:     t.Title.String(),
		Dir:       t.Dir.String(),
		Mode:      string(t.Mode),
		Agents:    agents,
	}
	if t.IsOrchestrated() {
		o := newAgentRow(t.Orchestrator)
		row.Orchestrator = &o
	}
	for _, c := range t.Checkouts {
		row.Checkouts = append(row.Checkouts, checkoutRow{
			Name:     c.Name.String(),
			Repo:     c.Repo.String(),
			RepoDir:  c.RepoDir.String(),
			Worktree: c.Worktree.String(),
			Base:     c.Base.String(),
		})
	}
	return row
}

// newAgentRow はオーケストレーターならリポとブランチを書かない(ゼロ値の repo.Path は "//" になるため)。
func newAgentRow(a agent.Agent) agentRow {
	row := agentRow{
		ID:       a.ID.String(),
		Role:     string(a.Role),
		Name:     a.Name.String(),
		Worktree: a.Worktree.String(),

		InTerminal: a.InTerminal,
	}
	if !a.Role.IsOrchestrator() {
		row.Repo = a.Repo.String()
		row.RepoDir = a.RepoDir.String()
		row.Branch = a.Branch.String()
		row.Base = a.Base.String()
	}
	if sid, ok := a.Session(); ok {
		row.SessionID = sid.String()
	}
	return row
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
	name, err := task.NewName(r.Name)
	if err != nil {
		return task.Task{}, err
	}
	br, err := r.branch()
	if err != nil {
		return task.Task{}, err
	}
	title, err := task.NewTitle(r.Title)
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
	t := task.Task{ID: id, Workspace: ws, Name: name, Branch: br, Title: title, Dir: dir, Mode: mode, Agents: agents}
	if r.Orchestrator != nil {
		if t.Orchestrator, err = r.Orchestrator.toDomain(); err != nil {
			return task.Task{}, err
		}
	}
	for _, cr := range r.Checkouts {
		c, err := cr.toDomain()
		if err != nil {
			return task.Task{}, err
		}
		t.Checkouts = append(t.Checkouts, c)
	}
	return t, nil
}

// branch はタスクのブランチ名を返す。まだ決まっていなければゼロ値。
// 前の版の state.json はタスクに branch が無く、エージェントがいればタスク名がブランチ名だった。
func (r taskRow) branch() (branch.Name, error) {
	if r.Branch != "" {
		return branch.NewName(r.Branch)
	}
	if slices.ContainsFunc(r.Agents, func(a agentRow) bool { return a.Branch != "" }) {
		return branch.NewName(r.Name)
	}
	return branch.Name{}, nil
}

func (r agentRow) toDomain() (agent.Agent, error) {
	id, err := agent.ParseID(r.ID)
	if err != nil {
		return agent.Agent{}, err
	}
	role, err := agent.ParseRole(r.Role)
	if err != nil {
		return agent.Agent{}, err
	}
	worktree, err := fspath.NewAbs(r.Worktree)
	if err != nil {
		return agent.Agent{}, err
	}
	var a agent.Agent
	if role.IsOrchestrator() {
		a = agent.NewOrchestrator(id, worktree)
	} else {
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
		var br branch.Name // 空は「まだブランチが無い」
		if r.Branch != "" {
			if br, err = branch.NewName(r.Branch); err != nil {
				return agent.Agent{}, err
			}
		}
		base, err := branch.NewName(r.Base)
		if err != nil {
			return agent.Agent{}, err
		}
		a = agent.New(id, name, rp, repoDir, worktree, br, base)
	}
	if r.SessionID != "" {
		sid, err := agent.NewSessionID(r.SessionID)
		if err != nil {
			return agent.Agent{}, err
		}
		a = a.WithSession(sid)
	}
	return a.WithTerminal(r.InTerminal), nil
}

func (r checkoutRow) toDomain() (task.Checkout, error) {
	name, err := agent.NewName(r.Name)
	if err != nil {
		return task.Checkout{}, err
	}
	rp, err := repo.NewPath(r.Repo)
	if err != nil {
		return task.Checkout{}, err
	}
	repoDir, err := fspath.NewAbs(r.RepoDir)
	if err != nil {
		return task.Checkout{}, err
	}
	worktree, err := fspath.NewAbs(r.Worktree)
	if err != nil {
		return task.Checkout{}, err
	}
	base, err := branch.NewName(r.Base)
	if err != nil {
		return task.Checkout{}, err
	}
	return task.Checkout{Name: name, Repo: rp, RepoDir: repoDir, Worktree: worktree, Base: base}, nil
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
		if row.Orchestrator != nil && row.Orchestrator.ID == id.String() {
			return true
		}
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

// Update は id のタスクを読み、fn を当てて保存する。読んでから書くまで store の mutex を持ち続けるので、
// 同時に呼ばれても互いの更新を失わない。fn がエラーを返したら何も書かずにそのエラーを返す。無い ID は ErrNotFound。
// fn は mutex の中で呼ばれるため、fn から Store を呼ばない(止まる)。
func (r *TaskRepository) Update(_ context.Context, id task.ID, fn func(task.Task) (task.Task, error)) (task.Task, error) {
	var updated task.Task
	err := r.store.tryUpdate(func(st *stateRow) error {
		i := slices.IndexFunc(st.Tasks, func(row taskRow) bool { return row.ID == id.String() })
		if i < 0 {
			return fmt.Errorf("%w: task %s", domain.ErrNotFound, id)
		}
		cur, err := st.Tasks[i].toDomain()
		if err != nil {
			return corrupt("タスク "+st.Tasks[i].ID, err)
		}
		next, err := fn(cur)
		if err != nil {
			return err
		}
		st.Tasks[i] = newTaskRow(next)
		updated = next
		return nil
	})
	if err != nil {
		return task.Task{}, err
	}
	return updated, nil
}

func (r *TaskRepository) Delete(_ context.Context, id task.ID) error {
	return r.store.update(func(st *stateRow) {
		st.Tasks = slices.DeleteFunc(st.Tasks, func(row taskRow) bool { return row.ID == id.String() })
	})
}
