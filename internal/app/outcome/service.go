// Package outcome はエージェントの成果(差分と PR)を調べ、PR を作るユースケース。
package outcome

import (
	"context"
	"fmt"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/outcome"
	"github.com/kukv/tsumugi/internal/domain/task"
)

var (
	errNoOutcome = fmt.Errorf("%w: オーケストレーターには成果がありません", domain.ErrConflict)
	errNoBranch  = fmt.Errorf("%w: まだブランチがありません", domain.ErrConflict)
	errNoCommits = fmt.Errorf("%w: PR にするコミットがありません", domain.ErrConflict)
	errNotHosted = fmt.Errorf("%w: GitHub のリポジトリではないため、PR を作れません", domain.ErrConflict)
)

// Tasks はエージェント(オーケストレーターを含む)からタスクを引く。
type Tasks interface {
	FindByAgent(ctx context.Context, id agent.ID) (task.Task, error)
}

// Git はエージェントの worktree とブランチを調べ、push する。実装は infra/git に置く。
type Git interface {
	// Changes は origin/<base> から b までのコミット済みの差分と、未コミットのファイルを数える。
	Changes(ctx context.Context, worktree fspath.Abs, b, base branch.Name) (outcome.Changes, error)
	// CommitSubjects は origin/<base> より進んだコミットの件名を、古い順に返す。
	CommitSubjects(ctx context.Context, worktree fspath.Abs, b, base branch.Name) ([]string, error)
	// Push は force せずに b を origin の同じ名前へ送る。
	Push(ctx context.Context, worktree fspath.Abs, b branch.Name) error
}

// GitHub は PR を調べ、作る。実装は infra/github に置く。
type GitHub interface {
	// Remote は本体の origin を読み、GitHub のリポジトリかを決める。
	Remote(ctx context.Context, repoDir fspath.Abs) (outcome.Remote, error)
	// PullRequests は head の PR を、閉じたものも含めて返す。
	PullRequests(ctx context.Context, r outcome.Remote, head branch.Name) ([]outcome.PullRequest, error)
	// CreatePullRequest は push 済みの head から base への PR を作る。
	CreatePullRequest(ctx context.Context, r outcome.Remote, head, base branch.Name, title, body string) error
}

type Deps struct {
	Tasks  Tasks
	Git    Git
	GitHub GitHub
}

type Service struct {
	d Deps
}

func NewService(d Deps) *Service { return &Service{d: d} }

// Changes はエージェントのブランチの差分の量を返す。
func (s *Service) Changes(ctx context.Context, id agent.ID) (outcome.Changes, error) {
	a, err := s.find(ctx, id)
	if err != nil {
		return outcome.Changes{}, err
	}
	return s.d.Git.Changes(ctx, a.Worktree, a.Branch, a.Base)
}

// PullRequest はエージェントのブランチの PR と、その有無を返す。GitHub のリポジトリでなければ NotHosted。
func (s *Service) PullRequest(ctx context.Context, id agent.ID) (outcome.PullRequest, outcome.Presence, error) {
	a, err := s.find(ctx, id)
	if err != nil {
		return outcome.PullRequest{}, outcome.PresenceAbsent, err
	}
	_, pr, p, err := s.pullRequest(ctx, a)
	return pr, p, err
}

// CreatePullRequest はエージェントのブランチを push して PR を作る。題は最初のコミットの件名、本文は件名の箇条書き。
// 画面が見たあとでエージェントが PR を作っていることがあるので、push の前に調べ直す。
func (s *Service) CreatePullRequest(ctx context.Context, id agent.ID) error {
	a, err := s.find(ctx, id)
	if err != nil {
		return err
	}
	c, err := s.d.Git.Changes(ctx, a.Worktree, a.Branch, a.Base)
	if err != nil {
		return err
	}
	if !c.CanOpenPullRequest() {
		return errNoCommits
	}
	r, pr, p, err := s.pullRequest(ctx, a)
	if err != nil {
		return err
	}
	if p.IsNotHosted() {
		return errNotHosted
	}
	if p.IsPresent() {
		return fmt.Errorf("%w: PR #%d がもうあります", domain.ErrConflict, pr.Number)
	}
	if err := s.d.Git.Push(ctx, a.Worktree, a.Branch); err != nil {
		return err
	}
	subjects, err := s.d.Git.CommitSubjects(ctx, a.Worktree, a.Branch, a.Base)
	if err != nil {
		return err
	}
	// 上で確かめたあとに、動いているエージェントがコミットを取り消すことがある
	if len(subjects) == 0 {
		return errNoCommits
	}
	return s.d.GitHub.CreatePullRequest(ctx, r, a.Branch, a.Base, subjects[0], "- "+strings.Join(subjects, "\n- "))
}

// pullRequest は a の本体の origin と、a のブランチの PR を調べる。GitHub のリポジトリでなければ gh で PR を調べない。
func (s *Service) pullRequest(ctx context.Context, a agent.Agent) (outcome.Remote, outcome.PullRequest, outcome.Presence, error) {
	r, err := s.d.GitHub.Remote(ctx, a.RepoDir)
	if err != nil {
		return outcome.Remote{}, outcome.PullRequest{}, outcome.PresenceAbsent, err
	}
	if !r.IsGitHub() {
		return r, outcome.PullRequest{}, outcome.PresenceNotHosted, nil
	}
	prs, err := s.d.GitHub.PullRequests(ctx, r, a.Branch)
	if err != nil {
		return outcome.Remote{}, outcome.PullRequest{}, outcome.PresenceAbsent, err
	}
	if pr, ok := outcome.Pick(prs, a.ID.IssuedAt()); ok {
		return r, pr, outcome.PresencePresent, nil
	}
	return r, outcome.PullRequest{}, outcome.PresenceAbsent, nil
}

// find は成果を持つエージェントを引く。オーケストレーターか、まだブランチが無ければ domain.ErrConflict。
func (s *Service) find(ctx context.Context, id agent.ID) (agent.Agent, error) {
	t, err := s.d.Tasks.FindByAgent(ctx, id)
	if err != nil {
		return agent.Agent{}, err
	}
	a, err := t.Agent(id)
	if err != nil {
		return agent.Agent{}, err
	}
	if a.Role.IsOrchestrator() {
		return agent.Agent{}, errNoOutcome
	}
	if a.Branch.IsZero() {
		return agent.Agent{}, errNoBranch
	}
	return a, nil
}
