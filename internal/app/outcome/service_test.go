package outcome_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	appoutcome "github.com/kukv/tsumugi/internal/app/outcome"
	"github.com/kukv/tsumugi/internal/app/outcome/outcometest"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/outcome"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

type env struct {
	svc          *appoutcome.Service
	log          *outcometest.Log
	git          *outcometest.Git
	github       *outcometest.GitHub
	orchestrator agent.Agent
	agent        agent.Agent
}

// newEnv はオーケストレーターとエージェントが 1 体ずつのタスクで、PR がまだ無く、進んだコミットが 2 つある状態を作る。
func newEnv() *env { return newEnvOn(must(branch.NewName("fix-login"))) }

// newEnvOn は newEnv と同じ状態を、エージェントのブランチを b にして作る。
func newEnvOn(b branch.Name) *env {
	taskDir := must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/fix-login")))
	log := &outcometest.Log{}
	e := &env{
		log:          log,
		git:          &outcometest.Git{Log: log, Diff: outcome.Changes{Commits: 2}, Subjects: []string{"fix: a", "test: b"}},
		github:       &outcometest.GitHub{Log: log, Origin: outcome.NewRemote("github.com", "kukv", "br-cluster", true)},
		orchestrator: agent.NewOrchestrator(agent.NewID(), taskDir),
		agent: agent.New(agent.NewID(), must(agent.NewName("br-cluster")), must(repo.NewPath(fspathtest.Path("/ghq/github.com/kukv/br-cluster"))),
			must(fspath.NewAbs(fspathtest.Path("/ghq/github.com/kukv/br-cluster"))), taskDir.Join("br-cluster"),
			b, must(branch.NewName("main"))),
	}
	tk := task.Task{
		ID: task.NewID(), Name: must(task.NewName("fix-login")), Dir: taskDir, Mode: task.ModeOrchestrated,
		Orchestrator: e.orchestrator, Agents: []agent.Agent{e.agent},
	}
	e.svc = appoutcome.NewService(appoutcome.Deps{
		Tasks: &tasktest.Repository{Items: []task.Task{tk}}, Git: e.git, GitHub: e.github,
	})
	return e
}

func (e *env) pullRequest(number int, s outcome.State, sinceAgent time.Duration) outcome.PullRequest {
	return outcome.PullRequest{Number: number, State: s, CreatedAt: e.agent.ID.IssuedAt().Add(sinceAgent)}
}

func TestCreatePushesThenCreates(t *testing.T) {
	e := newEnv()
	if err := e.svc.CreatePullRequest(context.Background(), e.agent.ID); err != nil {
		t.Fatal(err)
	}
	if want := []string{"changes", "remote", "list", "push", "subjects", "create"}; !slices.Equal(e.log.Calls, want) {
		t.Errorf("calls = %v, want %v", e.log.Calls, want)
	}
	a := e.agent
	diff := outcometest.Target{Worktree: a.Worktree, Branch: a.Branch, Base: a.Base}
	push := outcometest.Target{Worktree: a.Worktree, Branch: a.Branch}
	if want := []outcometest.Target{diff, push, diff}; !slices.Equal(e.git.Targets, want) {
		t.Errorf("git targets = %v, want %v", e.git.Targets, want)
	}
	if e.github.RemoteDir != a.RepoDir {
		t.Errorf("remote dir = %v, want %v", e.github.RemoteDir, a.RepoDir)
	}
	if e.github.ListedRemote != e.github.Origin || e.github.ListedHead != a.Branch {
		t.Errorf("listed = %v %v", e.github.ListedRemote, e.github.ListedHead)
	}
	want := outcometest.Created{Remote: e.github.Origin, Head: a.Branch, Base: a.Base, Title: "fix: a", Body: "- fix: a\n- test: b"}
	if e.github.Created != want {
		t.Errorf("created = %+v, want %+v", e.github.Created, want)
	}
}

func TestCreateStopsWhenPushFails(t *testing.T) {
	e := newEnv()
	e.git.PushErr = errors.New("rejected")
	if err := e.svc.CreatePullRequest(context.Background(), e.agent.ID); err != e.git.PushErr {
		t.Errorf("err = %v, want PushErr そのまま", err)
	}
	if slices.Contains(e.log.Calls, "create") {
		t.Errorf("calls = %v, push に失敗したのに PR を作った", e.log.Calls)
	}
}

// PR があるか分からないまま push しない。
func TestCreateStopsWhenLookupFails(t *testing.T) {
	e := newEnv()
	e.github.ListErr = errors.New("offline")
	if err := e.svc.CreatePullRequest(context.Background(), e.agent.ID); err != e.github.ListErr {
		t.Errorf("err = %v, want ListErr そのまま", err)
	}
	if slices.Contains(e.log.Calls, "push") {
		t.Errorf("calls = %v, PR を調べられないのに push した", e.log.Calls)
	}
}

// GitHub のリポジトリか分からないまま push しない。
func TestCreateStopsWhenRemoteFails(t *testing.T) {
	e := newEnv()
	e.github.RemoteErr = errors.New("gh がありません")
	if err := e.svc.CreatePullRequest(context.Background(), e.agent.ID); err != e.github.RemoteErr {
		t.Errorf("err = %v, want RemoteErr そのまま", err)
	}
	if slices.Contains(e.log.Calls, "push") {
		t.Errorf("calls = %v, GitHub か分からないのに push した", e.log.Calls)
	}
}

func TestCreatePullRequestRefusesNotHosted(t *testing.T) {
	e := newEnv()
	e.github.Origin = outcome.NewRemote("gitlab.com", "kukv", "br-cluster", false)
	err := e.svc.CreatePullRequest(context.Background(), e.agent.ID)
	if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "GitHub のリポジトリではないため、PR を作れません") {
		t.Errorf("err = %v, want GitHub ではない ErrConflict", err)
	}
	if slices.Contains(e.log.Calls, "push") || slices.Contains(e.log.Calls, "list") {
		t.Errorf("calls = %v, GitHub ではないのに PR を調べたか push した", e.log.Calls)
	}
}

func TestCreateRefusesExisting(t *testing.T) {
	for _, state := range []outcome.State{outcome.StateOpen, outcome.StateMerged, outcome.StateClosed} {
		t.Run(string(state), func(t *testing.T) {
			e := newEnv()
			e.github.PRs = []outcome.PullRequest{e.pullRequest(7, state, time.Hour)}
			err := e.svc.CreatePullRequest(context.Background(), e.agent.ID)
			if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "#7") {
				t.Errorf("err = %v, want #7 の ErrConflict", err)
			}
			if slices.Contains(e.log.Calls, "push") {
				t.Errorf("calls = %v, PR があるのに push した", e.log.Calls)
			}
		})
	}
}

func TestCreateRefusesWithoutCommits(t *testing.T) {
	e := newEnv()
	e.git.Diff = outcome.Changes{Uncommitted: 3}
	if err := e.svc.CreatePullRequest(context.Background(), e.agent.ID); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("err = %v, want ErrConflict", err)
	}
	if slices.Contains(e.log.Calls, "push") {
		t.Errorf("calls = %v, コミットが無いのに push した", e.log.Calls)
	}
}

// 確かめたあとに、動いているエージェントがコミットを取り消すことがある。
func TestCreateRefusesWhenCommitsDisappear(t *testing.T) {
	e := newEnv()
	e.git.Subjects = nil
	if err := e.svc.CreatePullRequest(context.Background(), e.agent.ID); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("err = %v, want ErrConflict", err)
	}
	if slices.Contains(e.log.Calls, "create") {
		t.Errorf("calls = %v, コミットが無いのに PR を作った", e.log.Calls)
	}
}

func TestPullRequestPresent(t *testing.T) {
	e := newEnv()
	e.github.PRs = []outcome.PullRequest{e.pullRequest(5, outcome.StateOpen, time.Hour)}
	pr, p, err := e.svc.PullRequest(context.Background(), e.agent.ID)
	if err != nil || !p.IsPresent() || pr.Number != 5 {
		t.Errorf("PullRequest = %+v, %v, %v, want #5", pr, p, err)
	}
}

func TestPullRequestSkipsOlderThanAgent(t *testing.T) {
	e := newEnv()
	e.github.PRs = []outcome.PullRequest{e.pullRequest(3, outcome.StateMerged, -time.Hour)}
	if pr, p, err := e.svc.PullRequest(context.Background(), e.agent.ID); err != nil || !p.IsAbsent() {
		t.Errorf("PullRequest = %+v, %v, %v, want 無し", pr, p, err)
	}
}

// origin の形が分からないリポジトリ(infra は空の Remote を返す)も GitHub ではない。
func TestPullRequestUnknownOriginNotHosted(t *testing.T) {
	e := newEnv()
	e.github.Origin = outcome.Remote{}
	if _, p, err := e.svc.PullRequest(context.Background(), e.agent.ID); err != nil || !p.IsNotHosted() {
		t.Errorf("PullRequest = %v, %v, want NotHosted", p, err)
	}
}

func TestPullRequestNotHosted(t *testing.T) {
	e := newEnv()
	e.github.Origin = outcome.NewRemote("gitlab.com", "kukv", "br-cluster", false)
	if pr, p, err := e.svc.PullRequest(context.Background(), e.agent.ID); err != nil || !p.IsNotHosted() {
		t.Errorf("PullRequest = %+v, %v, %v, want NotHosted", pr, p, err)
	}
	if slices.Contains(e.log.Calls, "list") {
		t.Errorf("calls = %v, GitHub ではないのに PR を調べた", e.log.Calls)
	}
}

func TestOrchestratorHasNoOutcome(t *testing.T) {
	e := newEnv()
	ctx, id := context.Background(), e.orchestrator.ID
	_, changesErr := e.svc.Changes(ctx, id)
	_, _, prErr := e.svc.PullRequest(ctx, id)
	for name, err := range map[string]error{
		"Changes": changesErr, "PullRequest": prErr, "CreatePullRequest": e.svc.CreatePullRequest(ctx, id),
	} {
		if !errors.Is(err, domain.ErrConflict) {
			t.Errorf("%s: err = %v, want ErrConflict", name, err)
		}
	}
	if len(e.log.Calls) != 0 {
		t.Errorf("calls = %v, want なし", e.log.Calls)
	}
}

// ブランチを切る前は、空のブランチ名で git と gh を呼ばない。
func TestWithoutBranch(t *testing.T) {
	e := newEnvOn(branch.Name{})
	ctx, id := context.Background(), e.agent.ID
	_, changesErr := e.svc.Changes(ctx, id)
	_, _, prErr := e.svc.PullRequest(ctx, id)
	for name, err := range map[string]error{
		"Changes": changesErr, "PullRequest": prErr, "CreatePullRequest": e.svc.CreatePullRequest(ctx, id),
	} {
		if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "まだブランチがありません") {
			t.Errorf("%s: err = %v, want 「まだブランチがありません」の ErrConflict", name, err)
		}
	}
	if len(e.log.Calls) != 0 {
		t.Errorf("calls = %v, want なし", e.log.Calls)
	}
}
