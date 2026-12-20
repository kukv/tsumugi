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
		{name: "validation", err: fmt.Errorf("%w: invalid branch name %q", domain.ErrValidation, "a..b"), wantCode: "validation", wantContains: "invalid branch name"},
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
