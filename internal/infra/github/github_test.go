package github

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/outcome"
)

func appRepo(*testing.T) outcome.Remote {
	return outcome.NewRemote("github.com", "example", "app", true)
}

func name(t *testing.T, raw string) branch.Name {
	t.Helper()
	b, err := branch.NewName(raw)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// fake は gh の代わりに out を返し、渡った引数を args に残す。
func fake(out string, args *[]string) *GitHub {
	return &GitHub{run: func(_ context.Context, a ...string) (string, error) {
		*args = a
		return out, nil
	}}
}

func TestPullRequests(t *testing.T) {
	out, err := os.ReadFile("testdata/pr-list.json")
	if err != nil {
		t.Fatal(err)
	}
	var args []string
	got, err := fake(string(out), &args).PullRequests(context.Background(), appRepo(t), name(t, "fix-login"))
	if err != nil {
		t.Fatal(err)
	}

	want := []outcome.PullRequest{
		{
			Number: 12, URL: "https://github.com/example/app/pull/12", Title: "fix: ログインできない不具合を直す",
			State: outcome.StateOpen, Review: outcome.ReviewRequired, CI: outcome.CIPending,
			CreatedAt: time.Date(2026, 12, 22, 14, 48, 0, 0, time.UTC),
		},
		{
			Number: 11, URL: "https://github.com/example/app/pull/11", Title: "wip: ログイン画面を作り直す",
			State: outcome.StateDraft, Review: outcome.ReviewNone, CI: outcome.CIFailure,
			CreatedAt: time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC),
		},
		{
			Number: 9, URL: "https://github.com/example/app/pull/9", Title: "fix: ログインの文言を直す",
			State: outcome.StateMerged, Review: outcome.ReviewApproved, CI: outcome.CINone,
			CreatedAt: time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC),
		},
	}
	if !slices.Equal(got, want) {
		t.Errorf("PullRequests = %+v, want %+v", got, want)
	}
	wantArgs := []string{
		"pr", "list", "-R", "github.com/example/app", "--head", "fix-login", "--state", "all", "--limit", "30",
		"--json", "number,url,title,state,isDraft,reviewDecision,isCrossRepository,createdAt,statusCheckRollup",
	}
	if !slices.Equal(args, wantArgs) {
		t.Errorf("args = %q, want %q", args, wantArgs)
	}
}

func TestPullRequestsNone(t *testing.T) {
	var args []string
	got, err := fake("[]\n", &args).PullRequests(context.Background(), appRepo(t), name(t, "fix-login"))
	if err != nil || got == nil || len(got) != 0 {
		t.Errorf("PullRequests = %#v, %v, want 空のスライス", got, err)
	}
}

func TestPullRequestsBroken(t *testing.T) {
	pr := func(fields string) string {
		return `[{"number":1,"state":"OPEN","createdAt":"2026-12-22T14:48:00Z",` + fields + `}]`
	}
	tests := map[string]string{
		"JSON が途中で切れている":      "{",
		"知らない state":          `[{"number":1,"state":"LOCKED","createdAt":"2026-12-22T14:48:00Z"}]`,
		"知らない種類のチェック":         pr(`"statusCheckRollup":[{"__typename":"Unknown"}]`),
		"時刻として読めない startedAt": pr(`"statusCheckRollup":[{"__typename":"CheckRun","status":"QUEUED","startedAt":"yesterday"}]`),
	}
	for title, out := range tests {
		t.Run(title, func(t *testing.T) {
			var args []string
			got, err := fake(out, &args).PullRequests(context.Background(), appRepo(t), name(t, "fix-login"))
			if err == nil || errors.Is(err, domain.ErrNotFound) {
				t.Errorf("PullRequests = %+v, %v, want ErrNotFound でないエラー", got, err)
			}
		})
	}
}

func TestReviewOf(t *testing.T) {
	// ほかの値は TestPullRequests の見本で確かめる。
	for raw, want := range map[string]outcome.Review{
		"CHANGES_REQUESTED": outcome.ReviewChangesRequested,
		"SOMETHING_NEW":     outcome.ReviewNone,
	} {
		if got := reviewOf(raw); got != want {
			t.Errorf("reviewOf(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestCheckRow(t *testing.T) {
	started := time.Date(2026, 12, 22, 14, 48, 50, 0, time.UTC)
	run := func(status, conclusion, startedAt string) checkRow {
		return checkRow{Typename: "CheckRun", Name: "test", WorkflowName: "CI", Status: status, Conclusion: conclusion, StartedAt: startedAt}
	}
	status := func(state string) checkRow {
		return checkRow{Typename: "StatusContext", Context: "ci/build", State: state, StartedAt: "2026-12-22T14:48:50Z"}
	}
	ran := func(r outcome.Result) outcome.Check {
		return outcome.Check{Name: "CI/test", Result: r, StartedAt: started}
	}
	reported := func(r outcome.Result) outcome.Check {
		return outcome.Check{Name: "ci/build", Result: r, StartedAt: started}
	}
	queued := outcome.Check{Name: "CI/test", Result: outcome.ResultPending}
	tests := []struct {
		row  checkRow
		want outcome.Check
	}{
		{run("COMPLETED", "NEUTRAL", "2026-12-22T14:48:50Z"), ran(outcome.ResultSuccess)},
		{run("COMPLETED", "SKIPPED", "2026-12-22T14:48:50Z"), ran(outcome.ResultSuccess)},
		{run("COMPLETED", "CANCELLED", "2026-12-22T14:48:50Z"), ran(outcome.ResultFailure)},
		{run("QUEUED", "", "0001-01-01T00:00:00Z"), queued},
		{run("QUEUED", "", ""), queued}, // 項目が無いときも空文字になる
		{status("SUCCESS"), reported(outcome.ResultSuccess)},
		{status("PENDING"), reported(outcome.ResultPending)},
		{status("EXPECTED"), reported(outcome.ResultPending)},
		{status("ERROR"), reported(outcome.ResultFailure)},
	}
	for _, tt := range tests {
		got, err := tt.row.check()
		if err != nil || got != tt.want {
			t.Errorf("%+v.check() = %+v, %v, want %+v", tt.row, got, err, tt.want)
		}
	}
}

func TestStateOfClosed(t *testing.T) {
	// 閉じた PR は、下書きのまま閉じていても closed。
	if got, err := stateOf("CLOSED", true); err != nil || got != outcome.StateClosed {
		t.Errorf("stateOf = %q, %v, want closed", got, err)
	}
}

// GitHub Enterprise のリポジトリも host/owner/name で指す。
func TestPullRequestsUsesSlug(t *testing.T) {
	var args []string
	r := outcome.NewRemote("ghe.example.com", "team", "api", true)
	if _, err := fake("[]", &args).PullRequests(context.Background(), r, name(t, "fix-login")); err != nil {
		t.Fatal(err)
	}
	if i := slices.Index(args, "-R"); i < 0 || i+1 >= len(args) || args[i+1] != "ghe.example.com/team/api" {
		t.Errorf("args = %q, want -R ghe.example.com/team/api", args)
	}
}

func TestCreatePullRequest(t *testing.T) {
	var args []string
	err := fake("https://github.com/example/app/pull/13\n", &args).
		CreatePullRequest(context.Background(), appRepo(t), name(t, "fix-login"), name(t, "main"), "fix: 直す", "")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"pr", "create", "-R", "github.com/example/app", "--head", "fix-login", "--base", "main",
		"--title", "fix: 直す", "--body", "",
	}
	if !slices.Equal(args, want) {
		t.Errorf("args = %q, want %q", args, want)
	}
}

// fakeGh は PATH を、script を中身にした偽の gh だけがある場所にする。
func fakeGh(t *testing.T, script string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("sh のスクリプトで偽のコマンドを作るため")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "gh"), []byte("#!/bin/sh\n"+script+"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
}

func TestRunReportsStderr(t *testing.T) {
	fakeGh(t, `echo "run gh auth login (GH_PROMPT_DISABLED=$GH_PROMPT_DISABLED)" >&2; exit 4`)
	_, err := New().PullRequests(context.Background(), appRepo(t), name(t, "fix-login"))
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want ErrConflict", err)
	}
	for _, want := range []string{"gh auth login", "GH_PROMPT_DISABLED=1"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("err = %v, want %q を含む", err, want)
		}
	}
}

func TestRunReportsTimeout(t *testing.T) {
	fakeGh(t, "exec /bin/sleep 10")
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	err := New().CreatePullRequest(ctx, appRepo(t), name(t, "fix-login"), name(t, "main"), "t", "")
	if !errors.Is(err, domain.ErrConflict) || !strings.Contains(err.Error(), "タイムアウト") {
		t.Errorf("err = %v, want タイムアウトを知らせる ErrConflict", err)
	}
}
