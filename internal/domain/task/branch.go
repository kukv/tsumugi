package task

import (
	"fmt"
	"slices"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// ResolveBranch は proposed(渡していなければゼロ値)から、このタスクで使うブランチ名を返す。
// まだ決まっていなければ proposed に決め、渡していなければ ErrValidation。
// 決まっていれば proposed は省けて、違う名前なら ErrConflict。
func (t Task) ResolveBranch(proposed branch.Name) (branch.Name, error) {
	if t.Branch.IsZero() {
		if proposed.IsZero() {
			return branch.Name{}, fmt.Errorf("%w: ブランチ名を決めて渡してください", domain.ErrValidation)
		}
		return proposed, nil
	}
	if !proposed.IsZero() && proposed != t.Branch {
		return branch.Name{}, fmt.Errorf("%w: このタスクのブランチ名は %s に決まっています", domain.ErrConflict, t.Branch)
	}
	return t.Branch, nil
}

// WithBranch はブランチ名がまだ決まっていないときだけ b にしたコピーを返す。
func (t Task) WithBranch(b branch.Name) Task {
	if t.Branch.IsZero() {
		t.Branch = b
	}
	return t
}

// Unbranched は id がブランチを切れるエージェントなら返す。
// オーケストレーターと、もうブランチのあるエージェントは ErrConflict。知らない ID は ErrNotFound。
func (t Task) Unbranched(id agent.ID) (agent.Agent, error) {
	if t.isOrchestrator(id) {
		return agent.Agent{}, fmt.Errorf("%w: オーケストレーターはブランチを切れません", domain.ErrConflict)
	}
	a, err := t.Agent(id)
	if err != nil {
		return agent.Agent{}, err
	}
	if !a.Branch.IsZero() {
		return agent.Agent{}, fmt.Errorf("%w: もうブランチ %s にいます。このまま作業してください", domain.ErrConflict, a.Branch)
	}
	return a, nil
}

// GiveBranch はブランチの無いエージェント id に b を持たせ、タスクの名前もまだなら b に決めたコピーを返す。元の Task は変えない。
// id がブランチを切れなければ Unbranched のエラーを返す。
func (t Task) GiveBranch(id agent.ID, b branch.Name) (Task, error) {
	a, err := t.Unbranched(id)
	if err != nil {
		return Task{}, err
	}
	a.Branch = b
	return t.WithBranch(b).ReplaceAgent(a)
}

// RepoDirs はエージェントとチェックアウトの本体を、重ねずに出てきた順で返す。
func (t Task) RepoDirs() []fspath.Abs {
	dirs := make([]fspath.Abs, 0, len(t.Agents)+len(t.Checkouts))
	add := func(d fspath.Abs) {
		if !slices.Contains(dirs, d) {
			dirs = append(dirs, d)
		}
	}
	for _, a := range t.Agents {
		add(a.RepoDir)
	}
	for _, c := range t.Checkouts {
		add(c.RepoDir)
	}
	return dirs
}
