// Package tasktest は app/task のテスト用のインメモリのフェイク。
package tasktest

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Repository は task.Repository のインメモリ実装。
type Repository struct {
	mu        sync.Mutex
	Items     []task.Task
	SaveErr   error // Save が返すエラー
	UpdateErr error // Update が返すエラー(fn は呼ばない)
}

func (r *Repository) List(context.Context) ([]task.Task, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]task.Task{}, r.Items...), nil
}

func (r *Repository) Find(_ context.Context, id task.ID) (task.Task, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, t := range r.Items {
		if t.ID == id {
			return t, nil
		}
	}
	return task.Task{}, fmt.Errorf("%w: task %s", domain.ErrNotFound, id)
}

func (r *Repository) FindByAgent(_ context.Context, id agent.ID) (task.Task, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, t := range r.Items {
		if _, err := t.Agent(id); err == nil {
			return t, nil
		}
	}
	return task.Task{}, fmt.Errorf("%w: agent %s", domain.ErrNotFound, id)
}

func (r *Repository) Save(_ context.Context, t task.Task) error {
	r.mu.Lock()
	defer r.mu.Unlock()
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

// Update は本物と同じく、読んでから書くまで mutex を持ち続ける。
func (r *Repository) Update(_ context.Context, id task.ID, fn func(task.Task) (task.Task, error)) (task.Task, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.UpdateErr != nil {
		return task.Task{}, r.UpdateErr
	}
	i := slices.IndexFunc(r.Items, func(t task.Task) bool { return t.ID == id })
	if i < 0 {
		return task.Task{}, fmt.Errorf("%w: task %s", domain.ErrNotFound, id)
	}
	next, err := fn(r.Items[i])
	if err != nil {
		return task.Task{}, err
	}
	r.Items[i] = next
	return next, nil
}

func (r *Repository) Delete(_ context.Context, id task.ID) error {
	r.mu.Lock()
	defer r.mu.Unlock()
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

// Call は Git への 1 回の呼び出し。使わない引数はゼロ値。
type Call struct {
	Method  string
	RepoDir fspath.Abs
	Path    fspath.Abs  // worktree のパス
	Branch  branch.Name // BranchExists・SwitchCreate・UndoSwitchCreate・DeleteBranchIfMerged のブランチ、AddDetachedWorktree・Detach の base
	Force   bool        // RemoveWorktree の force
}

// Ref はリポの中のブランチ。
type Ref struct {
	RepoDir fspath.Abs
	Branch  branch.Name
}

// Git は task.Git のフェイク。呼び出しを順に記録し、メソッドごとに返すエラーを差し替えられる。
// ブランチはリポごとに持ち、本物の git と同じく、あるブランチは作れず、worktree で使っているブランチは消せない。
type Git struct {
	// Dirs は worktree の有無を持つ。AddDetachedWorktree が worktree と親のタスクのディレクトリを「ある」ことにし、
	// RemoveWorktree が worktree を消す。必ず渡す。
	Dirs *Dirs

	Calls []Call
	// Errs はメソッド名ごとに返すエラー。
	Errs map[string]error
	// Fail は呼び出しごとに返すエラーを決める(リポや回数で変えたいとき)。nil を返せば Errs を見る。
	Fail func(c Call) error

	Default branch.Name   // DefaultBranch の結果。ゼロ値なら ErrNotFound
	Remote  []branch.Name // RemoteBranches の結果
	// Branches はリポごとにあるブランチ(ローカルかリモート)。SwitchCreate が足し、DeleteBranchIfMerged が消す。
	Branches map[Ref]bool
	Dirt     map[fspath.Abs]task.Dirtiness
	// BranchDirt は worktree が無いときの BranchDirtiness の結果。
	BranchDirt map[branch.Name]task.Dirtiness

	// heads は worktree ごとの本体と今のブランチ(ゼロ値なら detached)。
	heads map[fspath.Abs]Ref
}

func (g *Git) init() {
	if g.Branches == nil {
		g.Branches = map[Ref]bool{}
	}
	if g.heads == nil {
		g.heads = map[fspath.Abs]Ref{}
	}
}

func (g *Git) record(c Call) error {
	g.Calls = append(g.Calls, c)
	if g.Fail != nil {
		if err := g.Fail(c); err != nil {
			return err
		}
	}
	return g.Errs[c.Method]
}

// Called は method の呼び出しを順に返す。
func (g *Git) Called(method string) []Call {
	var out []Call
	for _, c := range g.Calls {
		if c.Method == method {
			out = append(out, c)
		}
	}
	return out
}

// Methods は呼ばれたメソッド名を順に返す。
func (g *Git) Methods() []string {
	names := make([]string, 0, len(g.Calls))
	for _, c := range g.Calls {
		names = append(names, c.Method)
	}
	return names
}

func (g *Git) Fetch(_ context.Context, repoDir fspath.Abs) error {
	return g.record(Call{Method: "Fetch", RepoDir: repoDir})
}

func (g *Git) DefaultBranch(_ context.Context, repoDir fspath.Abs) (branch.Name, error) {
	if err := g.record(Call{Method: "DefaultBranch", RepoDir: repoDir}); err != nil {
		return branch.Name{}, err
	}
	if g.Default.IsZero() {
		return branch.Name{}, fmt.Errorf("%w: default branch", domain.ErrNotFound)
	}
	return g.Default, nil
}

func (g *Git) RemoteBranches(_ context.Context, repoDir fspath.Abs) ([]branch.Name, error) {
	if err := g.record(Call{Method: "RemoteBranches", RepoDir: repoDir}); err != nil {
		return nil, err
	}
	return g.Remote, nil
}

func (g *Git) BranchExists(_ context.Context, repoDir fspath.Abs, b branch.Name) (bool, error) {
	if err := g.record(Call{Method: "BranchExists", RepoDir: repoDir, Branch: b}); err != nil {
		return false, err
	}
	return g.Branches[Ref{RepoDir: repoDir, Branch: b}], nil
}

func (g *Git) AddDetachedWorktree(_ context.Context, repoDir, path fspath.Abs, base branch.Name) error {
	if err := g.record(Call{Method: "AddDetachedWorktree", RepoDir: repoDir, Path: path, Branch: base}); err != nil {
		return err
	}
	// 親のパスが作れないのはテストの準備の誤り。git の失敗と取り違えないよう、エラーで返さずに落とす
	parent, err := fspath.NewAbs(filepath.Dir(path.String()))
	if err != nil {
		panic(fmt.Sprintf("tasktest: worktree の親のパスが不正: %v", err))
	}
	g.Dirs.Present[parent] = true
	g.Dirs.Present[path] = true
	g.init()
	g.heads[path] = Ref{RepoDir: repoDir}
	return nil
}

// SwitchCreate は本物の git と同じく、worktree が無いか、同じ名前のブランチがあれば失敗する。
func (g *Git) SwitchCreate(_ context.Context, worktree fspath.Abs, b branch.Name) error {
	if err := g.record(Call{Method: "SwitchCreate", Path: worktree, Branch: b}); err != nil {
		return err
	}
	g.init()
	h, ok := g.heads[worktree]
	if !ok {
		return fmt.Errorf("tasktest: worktree がない: %s", worktree)
	}
	ref := Ref{RepoDir: h.RepoDir, Branch: b}
	if g.Branches[ref] {
		return fmt.Errorf("tasktest: ブランチ %s はもうある", b)
	}
	g.Branches[ref] = true
	g.heads[worktree] = ref
	return nil
}

// UndoSwitchCreate は本物の git と同じく、worktree が b にいなければ失敗する。
func (g *Git) UndoSwitchCreate(_ context.Context, worktree fspath.Abs, b branch.Name) error {
	if err := g.record(Call{Method: "UndoSwitchCreate", Path: worktree, Branch: b}); err != nil {
		return err
	}
	g.init()
	h, ok := g.heads[worktree]
	if !ok || h.Branch != b {
		return fmt.Errorf("tasktest: worktree %s は %s にいない", worktree, b)
	}
	delete(g.Branches, h)
	g.heads[worktree] = Ref{RepoDir: h.RepoDir}
	return nil
}

func (g *Git) Detach(_ context.Context, worktree fspath.Abs, base branch.Name) error {
	if err := g.record(Call{Method: "Detach", Path: worktree, Branch: base}); err != nil {
		return err
	}
	g.init()
	h, ok := g.heads[worktree]
	if !ok {
		return fmt.Errorf("tasktest: worktree がない: %s", worktree)
	}
	g.heads[worktree] = Ref{RepoDir: h.RepoDir}
	return nil
}

// Dirtiness は worktree が無ければ、本物の git と同じく失敗する。
func (g *Git) Dirtiness(_ context.Context, worktree fspath.Abs) (task.Dirtiness, error) {
	if err := g.record(Call{Method: "Dirtiness", Path: worktree}); err != nil {
		return task.Dirtiness{}, err
	}
	if !g.Dirs.Present[worktree] {
		return task.Dirtiness{}, fmt.Errorf("tasktest: worktree がない: %s", worktree)
	}
	return g.Dirt[worktree], nil
}

func (g *Git) BranchDirtiness(_ context.Context, repoDir fspath.Abs, b branch.Name) (task.Dirtiness, error) {
	if err := g.record(Call{Method: "BranchDirtiness", RepoDir: repoDir, Branch: b}); err != nil {
		return task.Dirtiness{}, err
	}
	return g.BranchDirt[b], nil
}

// RemoveWorktree は worktree が無ければ、本物の git と同じく失敗する。
func (g *Git) RemoveWorktree(_ context.Context, repoDir, path fspath.Abs, force bool) error {
	if err := g.record(Call{Method: "RemoveWorktree", RepoDir: repoDir, Path: path, Force: force}); err != nil {
		return err
	}
	if !g.Dirs.Present[path] {
		return fmt.Errorf("tasktest: worktree がない: %s", path)
	}
	delete(g.Dirs.Present, path)
	delete(g.heads, path)
	return nil
}

// PruneWorktrees はディレクトリが無くなった worktree の登録を消す。
func (g *Git) PruneWorktrees(_ context.Context, repoDir fspath.Abs) error {
	if err := g.record(Call{Method: "PruneWorktrees", RepoDir: repoDir}); err != nil {
		return err
	}
	for path, h := range g.heads {
		if h.RepoDir == repoDir && !g.Dirs.Present[path] {
			delete(g.heads, path)
		}
	}
	return nil
}

// DeleteBranchIfMerged はいつも取り込み済みとして消す。無ければ (false, nil)、worktree で使っていれば本物と同じく失敗する。
func (g *Git) DeleteBranchIfMerged(_ context.Context, repoDir fspath.Abs, b, _ branch.Name) (bool, error) {
	if err := g.record(Call{Method: "DeleteBranchIfMerged", RepoDir: repoDir, Branch: b}); err != nil {
		return false, err
	}
	ref := Ref{RepoDir: repoDir, Branch: b}
	if !g.Branches[ref] {
		return false, nil
	}
	for path, h := range g.heads {
		if h == ref {
			return false, fmt.Errorf("tasktest: ブランチ %s は worktree %s で使っている", b, path)
		}
	}
	delete(g.Branches, ref)
	return true, nil
}

// HasBranch は repoDir に b があるかを返す。
func (g *Git) HasBranch(repoDir fspath.Abs, b branch.Name) bool {
	return g.Branches[Ref{RepoDir: repoDir, Branch: b}]
}

// Stopper は task.Stopper のフェイク。
type Stopper struct {
	Stopped    []agent.ID
	Retired    []agent.ID
	Reinstated []agent.ID
	// RetireErrs は Retire が ID ごとに返すエラー(止めるのに失敗した、を再現する)。
	RetireErrs map[agent.ID]error
	// OnStop は止めるとき(Stop と Retire)に呼ぶ(止まる直前にエージェントがファイルを書いた、を再現する)。
	OnStop func(id agent.ID)
}

func (s *Stopper) Stop(_ context.Context, id agent.ID) error {
	s.Stopped = append(s.Stopped, id)
	if s.OnStop != nil {
		s.OnStop(id)
	}
	return nil
}

func (s *Stopper) Retire(_ context.Context, id agent.ID) error {
	s.Retired = append(s.Retired, id)
	if s.OnStop != nil {
		s.OnStop(id)
	}
	return s.RetireErrs[id]
}

func (s *Stopper) Reinstate(id agent.ID) {
	s.Reinstated = append(s.Reinstated, id)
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

// Outbox は task.OutboxDeleter のフェイク。
type Outbox struct {
	Deleted []agent.ID
}

func (o *Outbox) Delete(_ context.Context, id agent.ID) error {
	o.Deleted = append(o.Deleted, id)
	return nil
}

// Publisher は app.Publisher のフェイク。発行したイベントを順に持つ。
type Publisher struct {
	mu     sync.Mutex
	events []app.Event
}

func (p *Publisher) Publish(e app.Event) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.events = append(p.events, e)
}

// Events は発行したイベントを順に返す。
func (p *Publisher) Events() []app.Event {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.events)
}
