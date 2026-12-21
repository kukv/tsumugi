package task

import (
	"fmt"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
)

// RequireOrchestrator は caller がこのタスクのオーケストレーターでなければ ErrConflict を返す。
func (t Task) RequireOrchestrator(caller agent.ID) error {
	if !t.isOrchestrator(caller) {
		return fmt.Errorf("%w: オーケストレーターだけが使えます", domain.ErrConflict)
	}
	return nil
}

// Recipient は from が to に送るときの宛先を返す。
// エージェントが送れる宛先は orchestrator だけ。オーケストレーターはエージェントの名前で送る。
func (t Task) Recipient(from agent.ID, to string) (agent.Agent, error) {
	if !t.IsOrchestrated() {
		return agent.Agent{}, fmt.Errorf("%w: ソロのタスクには送り先がありません", domain.ErrConflict)
	}
	sender, err := t.Agent(from)
	if err != nil {
		return agent.Agent{}, err
	}
	toOrchestrator := to == agent.OrchestratorName().String()
	if !t.isOrchestrator(sender.ID) {
		if !toOrchestrator {
			return agent.Agent{}, fmt.Errorf("%w: エージェントが送れる宛先は orchestrator だけです", domain.ErrValidation)
		}
		return t.Orchestrator, nil
	}
	if toOrchestrator {
		return agent.Agent{}, fmt.Errorf("%w: 自分には送れません", domain.ErrValidation)
	}
	for _, a := range t.Agents {
		if a.Name.String() == to {
			return a, nil
		}
	}
	return agent.Agent{}, fmt.Errorf("%w: エージェント %s はいません", domain.ErrNotFound, to)
}

// UserCopyTo は利用者が id のエージェントに送ったことを知らせる先を返す。
// オーケストレーターのいるタスクのエージェントなら、オーケストレーターと true。それ以外は false。
func (t Task) UserCopyTo(id agent.ID) (agent.Agent, bool) {
	if !t.IsOrchestrated() || t.index(id) < 0 {
		return agent.Agent{}, false
	}
	return t.Orchestrator, true
}
