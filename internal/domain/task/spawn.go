package task

import (
	"fmt"
	"slices"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// MaxAgents は 1 タスクのエージェントの上限。オーケストレーターは数えない。
const MaxAgents = 5

// SpawnPlan はエージェントを 1 体増やす計画。NewWorktree が true なら、Worktree と Branch を新しく作る。
type SpawnPlan struct {
	Name        agent.Name
	Checkout    Checkout
	Worktree    fspath.Abs
	Branch      branch.Name
	NewWorktree bool
}

// PlanSpawn は c のリポにエージェントを 1 体増やす計画を返す。
// b は ResolveBranch を通したブランチ名。c をまだ誰も使っていなければ、c の worktree とブランチ b を使う。
// 使っていれば、空いている最小の i ≥ 2 で、名前 <c.Name>-<i>、worktree <タスク>/<c.Name>-<i>、ブランチ <b>-<i> を新しく作る。
// ソロのタスクと、エージェントが MaxAgents 体いるときは ErrConflict。
func (t Task) PlanSpawn(c Checkout, b branch.Name) (SpawnPlan, error) {
	if !t.IsOrchestrated() {
		return SpawnPlan{}, fmt.Errorf("%w: ソロのタスクにはエージェントを増やせません", domain.ErrConflict)
	}
	if err := t.requireRoom(); err != nil {
		return SpawnPlan{}, err
	}
	if !t.inUse(c) {
		return SpawnPlan{Name: c.Name, Checkout: c, Worktree: c.Worktree, Branch: b}, nil
	}
	for i := 2; ; i++ {
		name, err := agent.NewName(fmt.Sprintf("%s-%d", c.Name, i))
		if err != nil {
			return SpawnPlan{}, err
		}
		// 名前は worktree のディレクトリ名も兼ねるので、チェックアウトの名前も避ける
		if t.memberNamed(name) || slices.ContainsFunc(t.Checkouts, func(o Checkout) bool { return sameDir(o.Name, name) }) {
			continue
		}
		br, err := b.Suffixed(i)
		if err != nil {
			return SpawnPlan{}, err
		}
		return SpawnPlan{Name: name, Checkout: c, Worktree: t.Dir.Join(name.String()), Branch: br, NewWorktree: true}, nil
	}
}

// AddAgent はエージェントを足したコピーを返す。上限を超えるか、名前がほかのメンバーとぶつかれば ErrConflict。
func (t Task) AddAgent(a agent.Agent) (Task, error) {
	if err := t.requireRoom(); err != nil {
		return Task{}, err
	}
	if t.memberNamed(a.Name) {
		return Task{}, fmt.Errorf("%w: エージェントの名前 %s はもう使われています", domain.ErrConflict, a.Name)
	}
	t.Agents = append(slices.Clone(t.Agents), a)
	return t, nil
}

func (t Task) requireRoom() error {
	if len(t.Agents) >= MaxAgents {
		return fmt.Errorf("%w: エージェントは %d 体までです", domain.ErrConflict, MaxAgents)
	}
	return nil
}

// memberNamed は name がメンバーの名前とぶつかるか(大文字と小文字を区別しない)を返す。
func (t Task) memberNamed(name agent.Name) bool {
	return slices.ContainsFunc(t.Members(), func(a agent.Agent) bool { return sameDir(a.Name, name) })
}
