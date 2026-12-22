package task_test

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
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

// unbranchedSolo はエージェントにもタスクにもまだブランチが無いソロのタスクを返す。
func unbranchedSolo(t *testing.T) task.Task {
	t.Helper()
	tk := soloTask(t, "github.com/kukv/structure")
	tk.Agents[0].Branch = branch.Name{}
	tk.Branch = branch.Name{}
	return tk
}

func TestUnbranched(t *testing.T) {
	tk := promoted(t, unbranchedSolo(t))
	a := tk.Agents[0]
	if got, err := tk.Unbranched(a.ID); err != nil || got != a {
		t.Fatalf("ブランチの無いエージェント = %+v, %v", got, err)
	}

	has := soloTask(t, "github.com/kukv/structure")
	has.Agents[0].Branch = mustBranch(t, "x")
	for name, tc := range map[string]struct {
		tk  task.Task
		id  agent.ID
		err error
		msg string
	}{
		"オーケストレーター":       {tk, tk.Orchestrator.ID, domain.ErrConflict, "オーケストレーターはブランチを切れません"},
		"もうブランチがある":       {has, has.Agents[0].ID, domain.ErrConflict, "もうブランチ x にいます。このまま作業してください"},
		"このタスクにいないエージェント": {tk, agent.NewID(), domain.ErrNotFound, ""},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := tc.tk.Unbranched(tc.id); !errors.Is(err, tc.err) || !strings.Contains(err.Error(), tc.msg) {
				t.Errorf("err = %v, want %v %q", err, tc.err, tc.msg)
			}
		})
	}
}

func TestGiveBranch(t *testing.T) {
	tk := unbranchedSolo(t)
	id, br := tk.Agents[0].ID, mustBranch(t, "align-url")

	got, err := tk.GiveBranch(id, br)
	if err != nil {
		t.Fatal(err)
	}
	if got.Branch != br || got.Agents[0].Branch != br || got.Agents[0].ID != id {
		t.Errorf("task=%q agent=%+v", got.Branch, got.Agents[0])
	}
	if !tk.Branch.IsZero() || !tk.Agents[0].Branch.IsZero() {
		t.Errorf("元のタスクが変わった: task=%q agent=%q", tk.Branch, tk.Agents[0].Branch)
	}
	if _, err := got.GiveBranch(id, mustBranch(t, "other")); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("もうブランチがある: err = %v", err)
	}
}
