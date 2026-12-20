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
		return ID{}, fmt.Errorf("%w: invalid task id %q", domain.ErrValidation, raw)
	}
	return ID(u), nil
}

func (id ID) String() string { return uuid.UUID(id).String() }

// Mode はタスクの進め方。
type Mode string

const ModeSolo Mode = "solo"

func ParseMode(raw string) (Mode, error) {
	if m := Mode(raw); m == ModeSolo {
		return m, nil
	}
	return "", fmt.Errorf("%w: invalid task mode %q", domain.ErrValidation, raw)
}

func (m Mode) IsSolo() bool { return m == ModeSolo }

type Task struct {
	ID        ID
	Workspace workspace.Name
	Name      branch.Name
	Dir       fspath.Abs
	Mode      Mode
	Agents    []agent.Agent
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
		Dir:       DirFor(ws, name),
		Mode:      ModeSolo,
		Agents:    []agent.Agent{a},
	}
}

func (t Task) IsSolo() bool { return t.Mode.IsSolo() }

func (t Task) index(id agent.ID) int {
	return slices.IndexFunc(t.Agents, func(a agent.Agent) bool { return a.ID == id })
}

// Agent は ID のエージェントを返す。なければ ErrNotFound。
func (t Task) Agent(id agent.ID) (agent.Agent, error) {
	i := t.index(id)
	if i < 0 {
		return agent.Agent{}, fmt.Errorf("%w: agent %s", domain.ErrNotFound, id)
	}
	return t.Agents[i], nil
}

// ReplaceAgent は同じ ID のエージェントを置き換えたコピーを返す。元の Task は変えない。
func (t Task) ReplaceAgent(a agent.Agent) (Task, error) {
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

// Blocker はタスクを閉じるのを妨げるエージェント。
type Blocker struct {
	Agent     agent.Agent
	Dirtiness Dirtiness
}

// Blockers は clean でないエージェントを Agents の順に返す。
func (t Task) Blockers(d map[agent.ID]Dirtiness) []Blocker {
	blockers := []Blocker{}
	for _, a := range t.Agents {
		if dirt := d[a.ID]; !dirt.IsClean() {
			blockers = append(blockers, Blocker{Agent: a, Dirtiness: dirt})
		}
	}
	return blockers
}

// RequireClosable は Blockers があれば ErrConflict を返す。
func (t Task) RequireClosable(d map[agent.ID]Dirtiness) error {
	blockers := t.Blockers(d)
	if len(blockers) == 0 {
		return nil
	}
	return fmt.Errorf("%w: %d agent(s) have uncommitted or unpushed changes (first: %s)",
		domain.ErrConflict, len(blockers), blockers[0].Agent.Name)
}
