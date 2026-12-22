package task

import (
	"fmt"
	"slices"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
)

// RequireSolo はソロでなければ ErrConflict を返す。
func (t Task) RequireSolo() error {
	if !t.IsSolo() {
		return fmt.Errorf("%w: このタスクにはもうオーケストレーターがいます", domain.ErrConflict)
	}
	return nil
}

// Promote はソロのタスクに o をオーケストレーターとして付けたコピーを返す。元の Task は変えない。
// Checkouts は、ソロのエージェントの worktree から作ったもの(先頭)と added。Agents は元のまま。
// ソロでなければ ErrConflict。
func (t Task) Promote(o agent.Agent, added []Checkout) (Task, error) {
	if err := t.RequireSolo(); err != nil {
		return Task{}, err
	}
	t.Checkouts = append(t.currentCheckouts(), added...)
	t.Mode = ModeOrchestrated
	t.Orchestrator = o
	t.Agents = slices.Clone(t.Agents)
	return t, nil
}
