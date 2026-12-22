package outcome_test

import (
	"slices"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/domain/outcome"
)

func TestPick(t *testing.T) {
	since := at(12, 0)
	pr := func(number int, s outcome.State, created time.Time) outcome.PullRequest {
		return outcome.PullRequest{Number: number, State: s, CreatedAt: created}
	}
	tests := []struct {
		name string
		prs  []outcome.PullRequest
		want int // 0 は「選ばない」
	}{
		{"PR なし", nil, 0},
		{"エージェントより前の PR は除く", []outcome.PullRequest{pr(3, outcome.StateMerged, at(11, 0))}, 0},
		{"ちょうど同じ時刻の PR は残す", []outcome.PullRequest{pr(3, outcome.StateOpen, since)}, 3},
		{"前の PR を除いて選ぶ", []outcome.PullRequest{
			pr(3, outcome.StateMerged, at(13, 0)),
			pr(4, outcome.StateOpen, at(14, 0)),
		}, 4},
		{"下書きは開いているので閉じたものより優先", []outcome.PullRequest{
			pr(5, outcome.StateClosed, at(14, 0)),
			pr(4, outcome.StateDraft, at(13, 0)),
		}, 4},
		{"開いているものが無ければ番号の大きいもの", []outcome.PullRequest{
			pr(3, outcome.StateClosed, at(13, 0)),
			pr(5, outcome.StateMerged, at(14, 0)),
		}, 5},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// 並びに依存しないことも確かめる。
			reversed := slices.Clone(tt.prs)
			slices.Reverse(reversed)
			for _, prs := range [][]outcome.PullRequest{tt.prs, reversed} {
				got, ok := outcome.Pick(prs, since)
				if ok != (tt.want != 0) || got.Number != tt.want {
					t.Errorf("Pick(%v) = #%d, %v, want #%d", prs, got.Number, ok, tt.want)
				}
			}
		})
	}
}
