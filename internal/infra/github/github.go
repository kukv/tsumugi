// Package github は gh コマンドで PR と CI の状況を調べ、PR を作る infra。
package github

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/outcome"
	"github.com/kukv/tsumugi/internal/domain/repo"
)

const (
	// timeout は gh を待つ上限。
	timeout = 30 * time.Second
	// waitDelay は gh が終わったあと、子が受け継いだ出力が閉じられるのを待つ上限。
	waitDelay = 2 * time.Second
)

// GitHub は gh コマンドで PR を扱う。
type GitHub struct {
	run func(ctx context.Context, args ...string) (string, error) // テストで差し替える
}

func New() *GitHub { return &GitHub{run: run} }

// run は gh を実行して標準出力を返す。
func run(ctx context.Context, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "gh", args...) //nolint:gosec // 引数は呼び出し側が固定のサブコマンドと値で組む
	cmd.WaitDelay = waitDelay
	cmd.Env = append(os.Environ(), "GH_PROMPT_DISABLED=1")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	// ErrWaitDelay は gh 自身は 0 で終わり、子が出力を持ったまま残ったとき。gh の結果としては成功
	if err != nil && !errors.Is(err, exec.ErrWaitDelay) {
		reason := strings.TrimSpace(stderr.String())
		switch {
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			reason = "時間内に返事がありませんでした（タイムアウト）"
		case reason == "":
			reason = err.Error()
		}
		return "", fmt.Errorf("%w: GitHub とやり取りできませんでした: %s", domain.ErrConflict, reason)
	}
	return string(out), nil
}

// prRow は gh pr list --json の 1 件。
type prRow struct {
	Number            int        `json:"number"`
	URL               string     `json:"url"`
	Title             string     `json:"title"`
	State             string     `json:"state"`
	IsDraft           bool       `json:"isDraft"`
	ReviewDecision    string     `json:"reviewDecision"`
	IsCrossRepository bool       `json:"isCrossRepository"`
	CreatedAt         time.Time  `json:"createdAt"`
	StatusCheckRollup []checkRow `json:"statusCheckRollup"`
}

// checkRow は statusCheckRollup の 1 件。CheckRun と StatusContext の項目が混ざる。
type checkRow struct {
	Typename     string `json:"__typename"`
	Name         string `json:"name"`         // CheckRun
	WorkflowName string `json:"workflowName"` // CheckRun
	Status       string `json:"status"`       // CheckRun
	Conclusion   string `json:"conclusion"`   // CheckRun
	Context      string `json:"context"`      // StatusContext
	State        string `json:"state"`        // StatusContext
	StartedAt    string `json:"startedAt"`    // 待ち行列では空のことがある
}

// PullRequests は head の PR を、閉じたものも含めて返す。fork の同じ名前のブランチの PR は除く。
func (g *GitHub) PullRequests(ctx context.Context, r repo.Path, head branch.Name) ([]outcome.PullRequest, error) {
	out, err := g.run(ctx, "pr", "list", "-R", r.String(), "--head", head.String(), "--state", "all", "--limit", "30",
		"--json", "number,url,title,state,isDraft,reviewDecision,isCrossRepository,createdAt,statusCheckRollup")
	if err != nil {
		return nil, err
	}
	var rows []prRow
	if err := json.Unmarshal([]byte(out), &rows); err != nil {
		return nil, fmt.Errorf("gh pr list の出力を読めません: %v", err)
	}
	prs := []outcome.PullRequest{}
	for _, row := range rows {
		if row.IsCrossRepository {
			continue
		}
		pr, err := row.pullRequest()
		if err != nil {
			return nil, fmt.Errorf("gh pr list の出力を読めません: PR #%d: %v", row.Number, err)
		}
		prs = append(prs, pr)
	}
	return prs, nil
}

// CreatePullRequest は push 済みの head から base への PR を作る。
func (g *GitHub) CreatePullRequest(ctx context.Context, r repo.Path, head, base branch.Name, title, body string) error {
	// --head があると、gh は push も fork もせず、聞いてもこない。
	_, err := g.run(ctx, "pr", "create", "-R", r.String(), "--head", head.String(), "--base", base.String(),
		"--title", title, "--body", body)
	return err
}

func (p prRow) pullRequest() (outcome.PullRequest, error) {
	state, err := stateOf(p.State, p.IsDraft)
	if err != nil {
		return outcome.PullRequest{}, err
	}
	checks := make([]outcome.Check, 0, len(p.StatusCheckRollup))
	for _, row := range p.StatusCheckRollup {
		c, err := row.check()
		if err != nil {
			return outcome.PullRequest{}, err
		}
		checks = append(checks, c)
	}
	return outcome.PullRequest{
		Number: p.Number, URL: p.URL, Title: p.Title,
		State: state, Review: reviewOf(p.ReviewDecision), CI: outcome.Summarize(checks),
		CreatedAt: p.CreatedAt,
	}, nil
}

func stateOf(state string, draft bool) (outcome.State, error) {
	switch state {
	case "MERGED":
		return outcome.StateMerged, nil
	case "CLOSED":
		return outcome.StateClosed, nil
	case "OPEN":
		if draft {
			return outcome.StateDraft, nil
		}
		return outcome.StateOpen, nil
	default:
		return "", fmt.Errorf("知らない state %q", state)
	}
}

func reviewOf(decision string) outcome.Review {
	switch decision {
	case "APPROVED":
		return outcome.ReviewApproved
	case "CHANGES_REQUESTED":
		return outcome.ReviewChangesRequested
	case "REVIEW_REQUIRED":
		return outcome.ReviewRequired
	default:
		return outcome.ReviewNone
	}
}

func (c checkRow) check() (outcome.Check, error) {
	var check outcome.Check
	switch c.Typename {
	case "CheckRun":
		check = outcome.Check{Name: c.WorkflowName + "/" + c.Name, Result: checkRunResult(c.Status, c.Conclusion)}
	case "StatusContext":
		check = outcome.Check{Name: c.Context, Result: statusContextResult(c.State)}
	default:
		return outcome.Check{}, fmt.Errorf("知らない種類のチェック %q", c.Typename)
	}
	if c.StartedAt != "" {
		started, err := time.Parse(time.RFC3339, c.StartedAt)
		if err != nil {
			return outcome.Check{}, fmt.Errorf("startedAt: %v", err)
		}
		check.StartedAt = started
	}
	return check, nil
}

func checkRunResult(status, conclusion string) outcome.Result {
	if status != "COMPLETED" {
		return outcome.ResultPending
	}
	switch conclusion {
	case "SUCCESS", "NEUTRAL", "SKIPPED":
		return outcome.ResultSuccess
	default:
		return outcome.ResultFailure
	}
}

func statusContextResult(state string) outcome.Result {
	switch state {
	case "SUCCESS":
		return outcome.ResultSuccess
	case "PENDING", "EXPECTED":
		return outcome.ResultPending
	default:
		return outcome.ResultFailure
	}
}
