package outcome

import "time"

// Result は 1 つのチェックの結果。
type Result string

const (
	ResultPending Result = "pending"
	ResultSuccess Result = "success"
	ResultFailure Result = "failure"
)

func (r Result) IsPending() bool { return r == ResultPending }
func (r Result) IsSuccess() bool { return r == ResultSuccess }
func (r Result) IsFailure() bool { return r == ResultFailure }

// Check は PR の 1 つのチェックの 1 回の実行。
type Check struct {
	Name      string
	Result    Result
	StartedAt time.Time
}

// CI は PR のチェック全体のまとめ。
type CI string

const (
	CINone    CI = "none"
	CIPending CI = "pending"
	CISuccess CI = "success"
	CIFailure CI = "failure"
)

func (c CI) IsNone() bool    { return c == CINone }
func (c CI) IsPending() bool { return c == CIPending }
func (c CI) IsSuccess() bool { return c == CISuccess }
func (c CI) IsFailure() bool { return c == CIFailure }

// Summarize はチェックをまとめる。失敗、実行中、成功の順に強い。
// 同じ名前のチェックは始まりがいちばん新しいものだけを見る(再実行で直った失敗を残さないため)。
func Summarize(checks []Check) CI {
	latest := map[string]Check{}
	for _, c := range checks {
		if prev, ok := latest[c.Name]; !ok || c.StartedAt.After(prev.StartedAt) {
			latest[c.Name] = c
		}
	}
	if len(latest) == 0 {
		return CINone
	}
	summary := CISuccess
	for _, c := range latest {
		if c.Result.IsFailure() {
			return CIFailure
		}
		if c.Result.IsPending() {
			summary = CIPending
		}
	}
	return summary
}
