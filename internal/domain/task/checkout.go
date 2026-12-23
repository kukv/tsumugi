package task

import (
	"fmt"
	"slices"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

// Pick はタスクを作るときに選んだリポ。Base はデフォルトブランチ。
type Pick struct {
	Repo    repo.Path
	RepoDir fspath.Abs
	Base    branch.Name
}

// Checkout は選んだリポの置き場所。Name は worktree のディレクトリ名と、1 体目のエージェント名を兼ねる。
type Checkout struct {
	Name     agent.Name
	Repo     repo.Path
	RepoDir  fspath.Abs // 本体(Repo.Dir() と同じ)
	Worktree fspath.Abs
	Base     branch.Name // デフォルトブランチ
}

// PlanCheckouts は選んだリポごとの置き場所 <taskDir>/<名前> を、選んだ順に決める。
// 名前はリポ名。選んだリポの中で名前がぶつかるか、名前が orchestrator のときは、ぶつかったもの全部を <親フォルダ名>-<name> にする。
// macOS のファイルシステムは大文字と小文字を区別しないので、ぶつかるかは大文字と小文字を区別せずに見る。
// 同じリポを 2 回選ぶ(大文字と小文字を区別しない)か、<親フォルダ名>-<name> にしてもぶつかるときは ErrValidation。
func PlanCheckouts(taskDir fspath.Abs, picks []Pick) ([]Checkout, error) {
	return planCheckouts(taskDir, nil, picks)
}

// PlanAdded は t に足すリポの置き場所 <t.Dir>/<名前> を、選んだ順に決める。
// 今あるチェックアウト(ソロならソロのエージェントのもの)は名前もディレクトリも変えない(エージェントが動いている)。
// 足すリポは <name> にし、今あるチェックアウト、ほかの足すリポ、orchestrator とぶつかるものだけを <親フォルダ名>-<name> にする。
// 今あるリポと同じリポを選ぶか、<親フォルダ名>-<name> にしてもぶつかるときは ErrValidation。
func (t Task) PlanAdded(picks []Pick) ([]Checkout, error) {
	return planCheckouts(t.Dir, t.currentCheckouts(), picks)
}

// currentCheckouts は今あるチェックアウトを返す。ソロはソロのエージェントの worktree から作る。
func (t Task) currentCheckouts() []Checkout {
	if !t.IsSolo() {
		return slices.Clone(t.Checkouts)
	}
	cs := make([]Checkout, 0, len(t.Agents))
	for _, a := range t.Agents {
		cs = append(cs, Checkout{Name: a.Name, Repo: a.Repo, RepoDir: a.RepoDir, Worktree: a.Worktree, Base: a.Base})
	}
	return cs
}

// planCheckouts は existing の名前を変えずに残し、picks の置き場所を決める。返すのは picks の分だけ。
func planCheckouts(taskDir fspath.Abs, existing []Checkout, picks []Pick) ([]Checkout, error) {
	count := map[string]int{}
	for _, c := range existing {
		count[strings.ToLower(c.Name.String())]++
	}
	for i, p := range picks {
		if slices.ContainsFunc(existing, func(c Checkout) bool { return c.Repo.Equal(p.Repo) }) {
			return nil, fmt.Errorf("%w: このタスクにもうあるリポジトリです: %s", domain.ErrValidation, p.Repo)
		}
		if slices.ContainsFunc(picks[:i], func(q Pick) bool { return q.Repo.Equal(p.Repo) }) {
			return nil, fmt.Errorf("%w: 同じリポジトリを 2 回選んでいます: %s", domain.ErrValidation, p.Repo)
		}
		count[strings.ToLower(p.Repo.Name())]++
	}
	cs := make([]Checkout, 0, len(picks))
	for _, p := range picks {
		raw := p.Repo.Name()
		if count[strings.ToLower(raw)] > 1 || strings.EqualFold(raw, agent.OrchestratorName().String()) {
			raw = p.Repo.Parent() + "-" + raw
		}
		name, err := agent.NewName(raw)
		if err != nil {
			return nil, err
		}
		taken := func(c Checkout) bool { return sameDir(c.Name, name) }
		if slices.ContainsFunc(existing, taken) || slices.ContainsFunc(cs, taken) {
			return nil, fmt.Errorf("%w: リポジトリの置き場所の名前 %s がぶつかります", domain.ErrValidation, name)
		}
		cs = append(cs, Checkout{Name: name, Repo: p.Repo, RepoDir: p.RepoDir, Worktree: taskDir.Join(raw), Base: p.Base})
	}
	return cs, nil
}

// FindCheckout はチェックアウトを名前(br-cluster)かリポの本体の絶対パスで引く。どちらでもなければ ErrNotFound。
// パスは Path.Equal で比べる(大文字と小文字、末尾の / の違いは同じリポとみなす)。
func (t Task) FindCheckout(ref string) (Checkout, error) {
	i := slices.IndexFunc(t.Checkouts, func(c Checkout) bool { return c.Name.String() == ref })
	if i < 0 {
		if p, err := repo.NewPath(ref); err == nil {
			i = slices.IndexFunc(t.Checkouts, func(c Checkout) bool { return c.Repo.Equal(p) })
		}
	}
	if i < 0 {
		return Checkout{}, fmt.Errorf("%w: このタスクのリポではありません: %s", domain.ErrNotFound, ref)
	}
	return t.Checkouts[i], nil
}

// sameDir は 2 つの名前が同じディレクトリになるか(大文字と小文字を区別しない)を返す。
func sameDir(a, b agent.Name) bool { return strings.EqualFold(a.String(), b.String()) }

// inUse は c の worktree をどれかのエージェントが使っているかを返す。
func (t Task) inUse(c Checkout) bool {
	return slices.ContainsFunc(t.Agents, func(a agent.Agent) bool { return a.Worktree == c.Worktree })
}
