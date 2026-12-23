// Package outcometest は app/outcome のテスト用のフェイク。Tasks は tasktest.Repository を使う。
package outcometest

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/outcome"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

// Log は Git と GitHub が共有する呼び出しの記録。呼ばれた順に "changes" / "push" / "subjects" / "list" / "create" を積む。
type Log struct {
	Calls []string
}

// Target は Git に渡された引数。Push では Base がゼロ値。
type Target struct {
	Worktree     fspath.Abs
	Branch, Base branch.Name
}

// Git は outcome.Git のフェイク。Diff と Subjects を返し、PushErr があれば Push で返す。
type Git struct {
	Log      *Log
	Diff     outcome.Changes
	Subjects []string
	PushErr  error

	Targets []Target // 呼ばれた順の引数
}

func (g *Git) record(call string, t Target) {
	g.Log.Calls = append(g.Log.Calls, call)
	g.Targets = append(g.Targets, t)
}

func (g *Git) Changes(_ context.Context, worktree fspath.Abs, b, base branch.Name) (outcome.Changes, error) {
	g.record("changes", Target{Worktree: worktree, Branch: b, Base: base})
	return g.Diff, nil
}

func (g *Git) CommitSubjects(_ context.Context, worktree fspath.Abs, b, base branch.Name) ([]string, error) {
	g.record("subjects", Target{Worktree: worktree, Branch: b, Base: base})
	return g.Subjects, nil
}

func (g *Git) Push(_ context.Context, worktree fspath.Abs, b branch.Name) error {
	g.record("push", Target{Worktree: worktree, Branch: b})
	return g.PushErr
}

// Created は CreatePullRequest に渡された引数。
type Created struct {
	Repo        repo.Path
	Head, Base  branch.Name
	Title, Body string
}

// GitHub は outcome.GitHub のフェイク。PRs か ListErr を返し、作った PR の引数を Created に残す。
type GitHub struct {
	Log     *Log
	PRs     []outcome.PullRequest
	ListErr error

	ListedRepo repo.Path
	ListedHead branch.Name
	Created    Created
}

func (g *GitHub) PullRequests(_ context.Context, r repo.Path, head branch.Name) ([]outcome.PullRequest, error) {
	g.Log.Calls = append(g.Log.Calls, "list")
	g.ListedRepo, g.ListedHead = r, head
	return g.PRs, g.ListErr
}

func (g *GitHub) CreatePullRequest(_ context.Context, r repo.Path, head, base branch.Name, title, body string) error {
	g.Log.Calls = append(g.Log.Calls, "create")
	g.Created = Created{Repo: r, Head: head, Base: base, Title: title, Body: body}
	return nil
}
