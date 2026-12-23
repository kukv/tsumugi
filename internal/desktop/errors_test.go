package desktop

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/settings"
)

func TestMarshalError(t *testing.T) {
	develop, trunk := must(branch.NewName("develop")), must(branch.NewName("trunk"))
	tests := []struct {
		name           string
		err            error
		wantCode       string
		wantMessage    string // 完全一致で確かめる固定文言
		wantContains   string // 理由を出すときに含まれるべき文字列
		wantCandidates []string
	}{
		{name: "validation", err: fmt.Errorf("%w: ブランチ名 %q は使えません", domain.ErrValidation, "a..b"), wantCode: "validation", wantContains: "ブランチ名"},
		{name: "conflict", err: fmt.Errorf("%w: 同じ名前のブランチがすでにあります", domain.ErrConflict), wantCode: "conflict", wantContains: "同じ名前のブランチがすでにあります"},
		{name: "not found", err: fmt.Errorf("%w: task 123", domain.ErrNotFound), wantCode: "not_found", wantMessage: "見つかりません"},
		{name: "need base", err: fmt.Errorf("作れません: %w", &apptask.NeedBaseError{Candidates: []branch.Name{develop, trunk}}), wantCode: "need_base", wantContains: "デフォルトブランチを選んでください", wantCandidates: []string{"develop", "trunk"}},
		{name: "need base without candidates", err: &apptask.NeedBaseError{}, wantCode: "need_base", wantContains: "デフォルトブランチを選んでください", wantCandidates: []string{}},
		{name: "internal", err: errors.New("x: /Users/someone/secret"), wantCode: "internal", wantMessage: "予期しないエラーが起きました"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			raw := MarshalError(tt.err)
			var got struct {
				Code       string    `json:"code"`
				Message    string    `json:"message"`
				Candidates *[]string `json:"candidates"`
			}
			if err := json.Unmarshal(raw, &got); err != nil {
				t.Fatalf("unmarshal %s: %v", raw, err)
			}
			if got.Code != tt.wantCode {
				t.Errorf("code = %q, want %q", got.Code, tt.wantCode)
			}
			if tt.wantMessage != "" && got.Message != tt.wantMessage {
				t.Errorf("message = %q, want %q", got.Message, tt.wantMessage)
			}
			if tt.wantContains != "" && !strings.Contains(got.Message, tt.wantContains) {
				t.Errorf("message = %q, want it to contain %q", got.Message, tt.wantContains)
			}
			if tt.wantCode == "internal" && strings.Contains(string(raw), "secret") {
				t.Errorf("internal leaks the cause: %s", raw)
			}
			switch {
			case tt.wantCandidates == nil && got.Candidates != nil:
				t.Errorf("candidates = %v, want none", *got.Candidates)
			case tt.wantCandidates != nil && (got.Candidates == nil || !slices.Equal(*got.Candidates, tt.wantCandidates)):
				t.Errorf("candidates in %s, want %v", raw, tt.wantCandidates)
			}
		})
	}
}

// TestMarshalErrorMessagesAreJapanese は、domain と app の実際のエラーが日本語の文言で画面に届くことを確かめる。
func TestMarshalErrorMessagesAreJapanese(t *testing.T) {
	_, branchErr := branch.NewName("a..b")
	_, terminalErr := settings.NewTerminalCommand("open -a Terminal")
	tests := []struct {
		name string
		err  error
		want string
	}{
		{"ブランチ名", branchErr, `入力が正しくありません: ブランチ名 "a..b" は使えません（「..」を含んでいます）`},
		{"ターミナルのコマンド", terminalErr, `入力が正しくありません: ターミナルのコマンドには {script} を入れてください: "open -a Terminal"`},
		{"ターミナルで操作中", apptask.ErrAgentInTerminal, "いまの状態ではできません: ターミナルで操作中のエージェントがあるため閉じられません"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got struct{ Message string }
			if err := json.Unmarshal(MarshalError(tt.err), &got); err != nil {
				t.Fatal(err)
			}
			if got.Message != tt.want {
				t.Fatalf("message = %q, want %q", got.Message, tt.want)
			}
		})
	}
}

func TestMarshalErrorFetchFailed(t *testing.T) {
	a, b := must(repo.NewPath("/ghq/github.com/kukv/br-cluster")), must(repo.NewPath("/ghq/github.com/bright-room/zitadel-tf"))
	err := fmt.Errorf("作れません: %w", &apptask.FetchFailedError{Repos: []repo.Path{a, b}, Causes: []error{errors.New("timeout"), errors.New("denied")}})
	var got struct {
		Code    string   `json:"code"`
		Message string   `json:"message"`
		Repos   []string `json:"repos"`
		Reasons []string `json:"reasons"`
	}
	if err := json.Unmarshal(MarshalError(err), &got); err != nil {
		t.Fatal(err)
	}
	if got.Code != "fetch_failed" {
		t.Errorf("code = %q, want fetch_failed", got.Code)
	}
	if want := []string{"/ghq/github.com/kukv/br-cluster", "/ghq/github.com/bright-room/zitadel-tf"}; !slices.Equal(got.Repos, want) {
		t.Errorf("repos = %v, want %v", got.Repos, want)
	}
	// 理由は repos と同じ順。画面は文を読み解かずにリポごとの理由を出す
	if want := []string{"timeout", "denied"}; !slices.Equal(got.Reasons, want) {
		t.Errorf("reasons = %v, want %v", got.Reasons, want)
	}
	for _, cause := range []string{"timeout", "denied"} {
		if !strings.Contains(got.Message, cause) {
			t.Errorf("message = %q, want it to contain %q", got.Message, cause)
		}
	}
}

func TestMarshalErrorFetchFailedReasonsNotNull(t *testing.T) {
	if got := string(MarshalError(&apptask.FetchFailedError{})); !strings.Contains(got, `"reasons":[]`) {
		t.Errorf("body = %s, want reasons to be []", got)
	}
}

func TestMarshalErrorNeedBaseCarriesRepo(t *testing.T) {
	r := must(repo.NewPath("/ghq/github.com/kukv/br-cluster"))
	var got struct {
		Code string `json:"code"`
		Repo string `json:"repo"`
	}
	if err := json.Unmarshal(MarshalError(&apptask.NeedBaseError{Repo: r}), &got); err != nil {
		t.Fatal(err)
	}
	if got.Code != "need_base" || got.Repo != "/ghq/github.com/kukv/br-cluster" {
		t.Fatalf("got %+v, want need_base for br-cluster", got)
	}
}
