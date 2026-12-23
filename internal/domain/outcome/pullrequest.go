package outcome

import (
	"cmp"
	"slices"
	"time"
)

// State は PR の状態。
type State string

const (
	StateDraft  State = "draft"
	StateOpen   State = "open"
	StateMerged State = "merged"
	StateClosed State = "closed"
)

func (s State) IsDraft() bool  { return s == StateDraft }
func (s State) IsMerged() bool { return s == StateMerged }
func (s State) IsClosed() bool { return s == StateClosed }

// IsOpen はまだ閉じていない状態(draft, open)かを返す。
func (s State) IsOpen() bool { return s == StateOpen || s.IsDraft() }

// Review は PR のレビューの状況。
type Review string

const (
	ReviewNone             Review = "none"
	ReviewRequired         Review = "required"
	ReviewApproved         Review = "approved"
	ReviewChangesRequested Review = "changes_requested"
)

func (r Review) IsNone() bool             { return r == ReviewNone }
func (r Review) IsRequired() bool         { return r == ReviewRequired }
func (r Review) IsApproved() bool         { return r == ReviewApproved }
func (r Review) IsChangesRequested() bool { return r == ReviewChangesRequested }

// PullRequest はエージェントのブランチの PR。
type PullRequest struct {
	Number    int
	URL       string
	Title     string
	State     State
	Review    Review
	CI        CI
	CreatedAt time.Time
}

// Pick は画面に出す PR を選ぶ。since より前に作られたものは、昔の同名ブランチの PR なので除く。
// 残りは開いているものを優先し、同じなら番号の大きいものを選ぶ。
func Pick(prs []PullRequest, since time.Time) (PullRequest, bool) {
	candidates := slices.DeleteFunc(slices.Clone(prs), func(p PullRequest) bool { return p.CreatedAt.Before(since) })
	if len(candidates) == 0 {
		return PullRequest{}, false
	}
	return slices.MaxFunc(candidates, func(a, b PullRequest) int {
		if a.State.IsOpen() != b.State.IsOpen() {
			if a.State.IsOpen() {
				return 1
			}
			return -1
		}
		return cmp.Compare(a.Number, b.Number)
	}), true
}
