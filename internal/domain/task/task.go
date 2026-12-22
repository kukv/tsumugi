// Package task はタスク(1 つのブランチ名で束ねたエージェントの集まり)の集約を定義する。
package task

import (
	"fmt"
	"slices"

	"github.com/google/uuid"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

type ID uuid.UUID

// NewID は UUIDv7 の ID を採番する。
func NewID() ID { return ID(uuid.Must(uuid.NewV7())) }

func ParseID(raw string) (ID, error) {
	u, err := uuid.Parse(raw)
	if err != nil {
		return ID{}, fmt.Errorf("%w: タスクの ID %q が正しくありません", domain.ErrValidation, raw)
	}
	return ID(u), nil
}

func (id ID) String() string { return uuid.UUID(id).String() }

// Mode はタスクの進め方。
type Mode string

const (
	ModeSolo         Mode = "solo"
	ModeOrchestrated Mode = "orchestrated"
)

func ParseMode(raw string) (Mode, error) {
	switch m := Mode(raw); m {
	case ModeSolo, ModeOrchestrated:
		return m, nil
	}
	return "", fmt.Errorf("%w: タスクの進め方 %q が正しくありません", domain.ErrValidation, raw)
}

func (m Mode) IsSolo() bool         { return m == ModeSolo }
func (m Mode) IsOrchestrated() bool { return m == ModeOrchestrated }

type Task struct {
	ID        ID
	Workspace workspace.Name
	Name      branch.Name
	// Branch はタスクのブランチ名。まだ決まっていなければゼロ値。
	Branch branch.Name
	// Title は表示名。付けていなければゼロ値で、表示には DisplayName を使う。
	Title Title
	Dir   fspath.Abs
	Mode  Mode
	// Orchestrator はオーケストレーター。ソロのタスクではゼロ値。
	Orchestrator agent.Agent
	// Agents はエージェントだけを持つ(オーケストレーターは入れない)。
	Agents []agent.Agent
	// Checkouts は選んだリポごとの置き場所。ソロのタスクは持たない。
	Checkouts []Checkout
}

// DirFor はタスクのディレクトリ <ws.Dir>/tasks/<name.DirName()> を返す。
func DirFor(ws workspace.Workspace, name branch.Name) fspath.Abs {
	return ws.Dir.Join("tasks", name.DirName())
}

// CreateSolo はエージェント 1 体のタスクを作る。
func CreateSolo(id ID, ws workspace.Workspace, name branch.Name, a agent.Agent) Task {
	return Task{
		ID:        id,
		Workspace: ws.Name,
		Name:      name,
		Branch:    a.Branch,
		Dir:       DirFor(ws, name),
		Mode:      ModeSolo,
		Agents:    []agent.Agent{a},
	}
}

// CreateOrchestrated はオーケストレーターと選んだリポの置き場所を持つタスクを作る。エージェントはまだいない。
func CreateOrchestrated(id ID, ws workspace.Workspace, name branch.Name, orchestrator agent.Agent, cs []Checkout) Task {
	return Task{
		ID:           id,
		Workspace:    ws.Name,
		Name:         name,
		Dir:          DirFor(ws, name),
		Mode:         ModeOrchestrated,
		Orchestrator: orchestrator,
		Agents:       []agent.Agent{},
		Checkouts:    cs,
	}
}

// Rename は表示名を title にしたコピーを返す。ゼロ値なら「付けていない」に戻る。
func (t Task) Rename(title Title) Task {
	t.Title = title
	return t
}

// DisplayName は画面に出す名前を返す。表示名を付けていなければブランチ名。
func (t Task) DisplayName() string {
	if t.Title.IsZero() {
		return t.Name.String()
	}
	return t.Title.String()
}

func (t Task) IsSolo() bool         { return t.Mode.IsSolo() }
func (t Task) IsOrchestrated() bool { return t.Mode.IsOrchestrated() }

// isOrchestrator は id がこのタスクのオーケストレーターかを返す。ソロのゼロ値には当たらない。
func (t Task) isOrchestrator(id agent.ID) bool {
	return t.IsOrchestrated() && t.Orchestrator.ID == id
}

// Members はオーケストレーター(いれば先頭)とエージェントを返す。
func (t Task) Members() []agent.Agent {
	if !t.IsOrchestrated() {
		return slices.Clone(t.Agents)
	}
	return append([]agent.Agent{t.Orchestrator}, t.Agents...)
}

func (t Task) index(id agent.ID) int {
	return slices.IndexFunc(t.Agents, func(a agent.Agent) bool { return a.ID == id })
}

// Agent は ID のエージェント(オーケストレーターを含む)を返す。なければ ErrNotFound。
func (t Task) Agent(id agent.ID) (agent.Agent, error) {
	if t.isOrchestrator(id) {
		return t.Orchestrator, nil
	}
	i := t.index(id)
	if i < 0 {
		return agent.Agent{}, fmt.Errorf("%w: agent %s", domain.ErrNotFound, id)
	}
	return t.Agents[i], nil
}

// ReplaceAgent は同じ ID のエージェント(オーケストレーターを含む)を置き換えたコピーを返す。元の Task は変えない。
func (t Task) ReplaceAgent(a agent.Agent) (Task, error) {
	if t.isOrchestrator(a.ID) {
		t.Orchestrator = a
		return t, nil
	}
	i := t.index(a.ID)
	if i < 0 {
		return Task{}, fmt.Errorf("%w: agent %s", domain.ErrNotFound, a.ID)
	}
	t.Agents = slices.Clone(t.Agents)
	t.Agents[i] = a
	return t, nil
}

// Dirtiness は worktree の未コミット・未 push の状況(git との間の生の値)。
type Dirtiness struct {
	Uncommitted []string
	Unpushed    int
}

func (d Dirtiness) IsClean() bool { return len(d.Uncommitted) == 0 && d.Unpushed == 0 }

// Worktree はタスクを閉じる前に調べる作業場所。Branch は誰も使っていないチェックアウトではゼロ値(detached)。
type Worktree struct {
	Name    agent.Name
	Dir     fspath.Abs
	RepoDir fspath.Abs
	Branch  branch.Name
}

// Worktrees はエージェントの worktree を Agents の順に、続けてどのエージェントも使っていないチェックアウトを返す。
// オーケストレーターの作業場所(タスクのディレクトリ)は含めない。
func (t Task) Worktrees() []Worktree {
	ws := make([]Worktree, 0, len(t.Agents)+len(t.Checkouts))
	for _, a := range t.Agents {
		ws = append(ws, Worktree{Name: a.Name, Dir: a.Worktree, RepoDir: a.RepoDir, Branch: a.Branch})
	}
	for _, c := range t.Checkouts {
		if !t.inUse(c) {
			ws = append(ws, Worktree{Name: c.Name, Dir: c.Worktree, RepoDir: c.RepoDir})
		}
	}
	return ws
}

// Blocker はタスクを閉じるのを妨げる worktree。
type Blocker struct {
	Name      agent.Name
	Worktree  fspath.Abs
	Dirtiness Dirtiness
}

// Blockers は clean でない worktree を Worktrees の順に返す。d は worktree のディレクトリごとの状況。
func (t Task) Blockers(d map[fspath.Abs]Dirtiness) []Blocker {
	blockers := []Blocker{}
	for _, w := range t.Worktrees() {
		if dirt := d[w.Dir]; !dirt.IsClean() {
			blockers = append(blockers, Blocker{Name: w.Name, Worktree: w.Dir, Dirtiness: dirt})
		}
	}
	return blockers
}

// RequireClosable は Blockers があれば ErrConflict を返す。
func (t Task) RequireClosable(d map[fspath.Abs]Dirtiness) error {
	blockers := t.Blockers(d)
	if len(blockers) == 0 {
		return nil
	}
	return fmt.Errorf("%w: 未コミットか未 push の変更がある worktree が %d 個あります（最初: %s）",
		domain.ErrConflict, len(blockers), blockers[0].Name)
}
