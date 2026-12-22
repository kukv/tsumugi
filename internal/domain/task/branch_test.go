package task_test

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/task"
)

func TestResolveBranch(t *testing.T) {
	fix, other := mustBranch(t, "align-url"), mustBranch(t, "other")
	tests := map[string]struct {
		decided, proposed, want branch.Name
		err                     error
		msg                     string
	}{
		"最初の名前に決まる":      {proposed: fix, want: fix},
		"決まっていれば省ける":     {decided: fix, want: fix},
		"同じ名前はそのまま":      {decided: fix, proposed: fix, want: fix},
		"決まっておらず、渡していない": {err: domain.ErrValidation, msg: "ブランチ名を決めて渡してください"},
		"決まった名前と違う":      {decided: fix, proposed: other, err: domain.ErrConflict, msg: "このタスクのブランチ名は align-url に決まっています"},
	}
	for name, tc := range tests {
		t.Run(name, func(t *testing.T) {
			got, err := task.Task{Branch: tc.decided}.ResolveBranch(tc.proposed)
			if got != tc.want || !errors.Is(err, tc.err) {
				t.Fatalf("got %q, %v", got, err)
			}
			if err != nil && !strings.Contains(err.Error(), tc.msg) {
				t.Errorf("err = %q, want %q", err, tc.msg)
			}
		})
	}
}

func TestWithBranch(t *testing.T) {
	fix, other := mustBranch(t, "align-url"), mustBranch(t, "other")
	undecided := task.Task{}
	decided := undecided.WithBranch(fix)
	if decided.Branch != fix || !undecided.Branch.IsZero() {
		t.Fatalf("decided=%q 元=%q", decided.Branch, undecided.Branch)
	}
	if got := decided.WithBranch(other); got.Branch != fix {
		t.Errorf("決まった名前を上書きした: %q", got.Branch)
	}
}

func TestRepoDirs(t *testing.T) {
	// 昇格したタスクのように、エージェントとチェックアウトが同じ本体を指しても 1 回だけ返す
	tk := orchestratedTask(t, "github.com/kukv/br-cluster", "github.com/kukv/zitadel-tf")
	p, err := tk.PlanSpawn(mustCheckout(t, tk, "zitadel-tf"), mustBranch(t, "align-url"))
	if err != nil {
		t.Fatal(err)
	}
	tk = addPlanned(t, tk, p)
	want := []fspath.Abs{tk.Checkouts[1].RepoDir, tk.Checkouts[0].RepoDir}
	if got := tk.RepoDirs(); !slices.Equal(got, want) {
		t.Errorf("RepoDirs = %v, want %v", got, want)
	}
}
