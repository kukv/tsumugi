// Package tasktest は app/task のテスト用のインメモリのフェイク。
package tasktest

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Repository は task.Repository のインメモリ実装。
type Repository struct {
	Items   []task.Task
	SaveErr error // Save が返すエラー
}

func (r *Repository) List(context.Context) ([]task.Task, error) {
	return append([]task.Task{}, r.Items...), nil
}

func (r *Repository) Find(_ context.Context, id task.ID) (task.Task, error) {
	for _, t := range r.Items {
		if t.ID == id {
			return t, nil
		}
	}
	return task.Task{}, fmt.Errorf("%w: task %s", domain.ErrNotFound, id)
}

func (r *Repository) FindByAgent(_ context.Context, id agent.ID) (task.Task, error) {
	for _, t := range r.Items {
		if _, err := t.Agent(id); err == nil {
			return t, nil
		}
	}
	return task.Task{}, fmt.Errorf("%w: agent %s", domain.ErrNotFound, id)
}

func (r *Repository) Save(_ context.Context, t task.Task) error {
	if r.SaveErr != nil {
		return r.SaveErr
	}
	for i, it := range r.Items {
		if it.ID == t.ID {
			r.Items[i] = t
			return nil
		}
	}
	r.Items = append(r.Items, t)
	return nil
}

func (r *Repository) Delete(_ context.Context, id task.ID) error {
	for i, it := range r.Items {
		if it.ID == id {
			r.Items = append(r.Items[:i], r.Items[i+1:]...)
			return nil
		}
	}
	return fmt.Errorf("%w: task %s", domain.ErrNotFound, id)
}

// Workspaces は task.WorkspaceFinder のインメモリ実装。
type Workspaces struct {
	Items []workspace.Workspace
}

func (w Workspaces) Find(_ context.Context, name workspace.Name) (workspace.Workspace, error) {
	for _, it := range w.Items {
		if it.Name == name {
			return it, nil
		}
	}
	return workspace.Workspace{}, fmt.Errorf("%w: workspace %s", domain.ErrNotFound, name)
}

// Dirs は task.Dirs のインメモリ実装。ディレクトリを集合で持つ。
type Dirs struct {
	Present map[fspath.Abs]bool
	Removed []fspath.Abs
	Err     error // RemoveAll が返すエラー(エラーのときは何も消さない)
}

func NewDirs() *Dirs { return &Dirs{Present: map[fspath.Abs]bool{}} }

func (d *Dirs) Exists(_ context.Context, dir fspath.Abs) (bool, error) {
	return d.Present[dir], nil
}

// RemoveAll は dir とその下のディレクトリを消す。無くてもエラーにしない。
func (d *Dirs) RemoveAll(_ context.Context, dir fspath.Abs) error {
	d.Removed = append(d.Removed, dir)
	if d.Err != nil {
		return d.Err
	}
	prefix := dir.String() + string(filepath.Separator)
	for p := range d.Present {
		if p == dir || strings.HasPrefix(p.String(), prefix) {
			delete(d.Present, p)
		}
	}
	return nil
}

// Call は Git への 1 回の呼び出し。
type Call struct {
	Method string
	Force  bool // RemoveWorktree の force
}

// Git は task.Git のフェイク。呼び出しを順に記録し、メソッドごとに返すエラーを差し替えられる。
type Git struct {
	// Dirs は worktree の有無を持つ。AddDetachedWorktree が worktree と親のタスクのディレクトリを「ある」ことにし、
	// RemoveWorktree が worktree を消す。必ず渡す。
	Dirs *Dirs

	Calls []Call
	// Errs はメソッド名ごとに返すエラー。
	Errs map[string]error

	Default  branch.Name   // DefaultBranch の結果。ゼロ値なら ErrNotFound
	Remote   []branch.Name // RemoteBranches の結果
	Existing map[branch.Name]bool
	Dirt     map[fspath.Abs]task.Dirtiness
	// BranchDirt は worktree が無いときの BranchDirtiness の結果。
	BranchDirt map[branch.Name]task.Dirtiness
}

func (g *Git) record(method string, force bool) error {
	g.Calls = append(g.Calls, Call{Method: method, Force: force})
	return g.Errs[method]
}

// Methods は呼ばれたメソッド名を順に返す。
func (g *Git) Methods() []string {
	names := make([]string, 0, len(g.Calls))
	for _, c := range g.Calls {
		names = append(names, c.Method)
	}
	return names
}

func (g *Git) Fetch(context.Context, fspath.Abs) error { return g.record("Fetch", false) }

func (g *Git) DefaultBranch(context.Context, fspath.Abs) (branch.Name, error) {
	if err := g.record("DefaultBranch", false); err != nil {
		return branch.Name{}, err
	}
	if g.Default.IsZero() {
		return branch.Name{}, fmt.Errorf("%w: default branch", domain.ErrNotFound)
	}
	return g.Default, nil
}

func (g *Git) RemoteBranches(context.Context, fspath.Abs) ([]branch.Name, error) {
	if err := g.record("RemoteBranches", false); err != nil {
		return nil, err
	}
	return g.Remote, nil
}

func (g *Git) BranchExists(_ context.Context, _ fspath.Abs, b branch.Name) (bool, error) {
	if err := g.record("BranchExists", false); err != nil {
		return false, err
	}
	return g.Existing[b], nil
}

func (g *Git) AddDetachedWorktree(_ context.Context, _, path fspath.Abs, _ branch.Name) error {
	if err := g.record("AddDetachedWorktree", false); err != nil {
		return err
	}
	// 親のパスが作れないのはテストの準備の誤り。git の失敗と取り違えないよう、エラーで返さずに落とす
	parent, err := fspath.NewAbs(filepath.Dir(path.String()))
	if err != nil {
		panic(fmt.Sprintf("tasktest: worktree の親のパスが不正: %v", err))
	}
	g.Dirs.Present[parent] = true
	g.Dirs.Present[path] = true
	return nil
}

func (g *Git) SwitchCreate(context.Context, fspath.Abs, branch.Name) error {
	return g.record("SwitchCreate", false)
}

// Dirtiness は worktree が無ければ、本物の git と同じく失敗する。
func (g *Git) Dirtiness(_ context.Context, worktree fspath.Abs) (task.Dirtiness, error) {
	if err := g.record("Dirtiness", false); err != nil {
		return task.Dirtiness{}, err
	}
	if !g.Dirs.Present[worktree] {
		return task.Dirtiness{}, fmt.Errorf("tasktest: worktree がない: %s", worktree)
	}
	return g.Dirt[worktree], nil
}

func (g *Git) BranchDirtiness(_ context.Context, _ fspath.Abs, b branch.Name) (task.Dirtiness, error) {
	if err := g.record("BranchDirtiness", false); err != nil {
		return task.Dirtiness{}, err
	}
	return g.BranchDirt[b], nil
}

// RemoveWorktree は worktree が無ければ、本物の git と同じく失敗する。
func (g *Git) RemoveWorktree(_ context.Context, _, path fspath.Abs, force bool) error {
	if err := g.record("RemoveWorktree", force); err != nil {
		return err
	}
	if !g.Dirs.Present[path] {
		return fmt.Errorf("tasktest: worktree がない: %s", path)
	}
	delete(g.Dirs.Present, path)
	return nil
}

func (g *Git) PruneWorktrees(context.Context, fspath.Abs) error {
	return g.record("PruneWorktrees", false)
}

func (g *Git) DeleteBranchIfMerged(context.Context, fspath.Abs, branch.Name, branch.Name) (bool, error) {
	if err := g.record("DeleteBranchIfMerged", false); err != nil {
		return false, err
	}
	return true, nil
}

// Stopper は task.Stopper のフェイク。
type Stopper struct {
	Stopped []agent.ID
	// OnStop は止めるときに呼ぶ(止まる直前にエージェントがファイルを書いた、を再現する)。
	OnStop func(id agent.ID)
}

func (s *Stopper) Stop(_ context.Context, id agent.ID) error {
	s.Stopped = append(s.Stopped, id)
	if s.OnStop != nil {
		s.OnStop(id)
	}
	return nil
}

// Statuses は task.StatusReader のフェイク。無い ID は stopped。
type Statuses map[agent.ID]agent.Status

func (s Statuses) Status(id agent.ID) agent.Status {
	if st, ok := s[id]; ok {
		return st
	}
	return agent.StatusStopped
}

// Timeline は task.TimelineDeleter のフェイク。
type Timeline struct {
	Deleted []agent.ID
}

func (t *Timeline) Delete(_ context.Context, id agent.ID) error {
	t.Deleted = append(t.Deleted, id)
	return nil
}
