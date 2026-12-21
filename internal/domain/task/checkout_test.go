package task_test

import (
	"errors"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
)

func mustAbs(t *testing.T, raw string) fspath.Abs {
	t.Helper()
	p, err := fspath.NewAbs(raw)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func pick(t *testing.T, path string) task.Pick {
	t.Helper()
	r, err := repo.NewPath(path)
	if err != nil {
		t.Fatal(err)
	}
	return task.Pick{Repo: r, RepoDir: mustAbs(t, "/ghq/"+path), Base: mustBranch(t, "main")}
}

// orchestratedTask は repos を選んだオーケストレーターのいるタスク(名前 feature/x)を作る。
func orchestratedTask(t *testing.T, repos ...string) task.Task {
	t.Helper()
	ws := newWorkspace(t)
	name := mustBranch(t, "feature/x")
	dir := task.DirFor(ws, name)
	picks := make([]task.Pick, 0, len(repos))
	for _, r := range repos {
		picks = append(picks, pick(t, r))
	}
	cs, err := task.PlanCheckouts(dir, picks)
	if err != nil {
		t.Fatal(err)
	}
	return task.CreateOrchestrated(task.NewID(), ws, name, agent.NewOrchestrator(agent.NewID(), dir), cs)
}

func TestPlanCheckoutsNameCollision(t *testing.T) {
	cs, err := task.PlanCheckouts(mustAbs(t, "/ws/a/tasks/x"), []task.Pick{
		pick(t, "github.com/bright-room/structure"), pick(t, "github.com/kukv/structure"), pick(t, "github.com/kukv/tsumugi"),
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"bright-room-structure", "kukv-structure", "tsumugi"}
	if len(cs) != len(want) {
		t.Fatalf("len = %d, want %d", len(cs), len(want))
	}
	for i, c := range cs {
		if c.Name.String() != want[i] || c.Worktree.String() != "/ws/a/tasks/x/"+want[i] {
			t.Errorf("checkout[%d] = %s %s, want %s", i, c.Name, c.Worktree, want[i])
		}
	}
	if cs[2].Repo.String() != "github.com/kukv/tsumugi" || cs[2].RepoDir.String() != "/ghq/github.com/kukv/tsumugi" || cs[2].Base.String() != "main" {
		t.Errorf("checkout[2] = %+v", cs[2])
	}
}

func TestPlanCheckoutsRejects(t *testing.T) {
	dir := mustAbs(t, "/ws/a/tasks/x")
	if _, err := task.PlanCheckouts(dir, []task.Pick{pick(t, "github.com/kukv/a"), pick(t, "github.com/kukv/a")}); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("同じリポを 2 回: err = %v, want ErrValidation", err)
	}

	cs, err := task.PlanCheckouts(dir, []task.Pick{pick(t, "github.com/kukv/orchestrator"), pick(t, "github.com/kukv/tsumugi")})
	if err != nil {
		t.Fatal(err)
	}
	if cs[0].Name.String() != "kukv-orchestrator" || cs[1].Name.String() != "tsumugi" {
		t.Errorf("names = %s, %s; want kukv-orchestrator, tsumugi", cs[0].Name, cs[1].Name)
	}

	// <owner>-<name> にしてもぶつかるもの(ホストだけ違う)は、同じ名前を作らずに断る
	if _, err := task.PlanCheckouts(dir, []task.Pick{pick(t, "github.com/kukv/x"), pick(t, "gitlab.com/kukv/x")}); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("ホスト違いの同名: err = %v, want ErrValidation", err)
	}
	// <owner>-<name> が、別のリポの名前とぶつかる
	if _, err := task.PlanCheckouts(dir, []task.Pick{pick(t, "github.com/a/x"), pick(t, "github.com/b/x"), pick(t, "github.com/c/a-x")}); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("<owner>-<name> と別のリポ: err = %v, want ErrValidation", err)
	}
}

func TestPlanCheckoutsIgnoresCase(t *testing.T) {
	// macOS のファイルシステムは大文字と小文字を区別しないので、Foo と foo は同じディレクトリになる
	cs, err := task.PlanCheckouts(mustAbs(t, "/ws/a/tasks/x"), []task.Pick{
		pick(t, "github.com/a/Foo"), pick(t, "github.com/b/foo"), pick(t, "github.com/kukv/Orchestrator"),
	})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"a-Foo", "b-foo", "kukv-Orchestrator"}
	for i, c := range cs {
		if c.Name.String() != want[i] || c.Worktree.String() != "/ws/a/tasks/x/"+want[i] {
			t.Errorf("checkout[%d] = %s %s, want %s", i, c.Name, c.Worktree, want[i])
		}
	}
	// <owner>-<name> にしても大文字と小文字だけが違う
	if _, err := task.PlanCheckouts(mustAbs(t, "/ws/a/tasks/x"), []task.Pick{pick(t, "github.com/kukv/x"), pick(t, "gitlab.com/Kukv/X")}); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("大文字と小文字だけ違う <owner>-<name>: err = %v, want ErrValidation", err)
	}
}

func TestFindCheckout(t *testing.T) {
	tk := orchestratedTask(t, "github.com/kukv/br-cluster", "github.com/kukv/zitadel-tf")
	for _, ref := range []string{"zitadel-tf", "github.com/kukv/zitadel-tf"} {
		c, err := tk.FindCheckout(ref)
		if err != nil || c.Name.String() != "zitadel-tf" {
			t.Errorf("FindCheckout(%q) = %s, %v", ref, c.Name, err)
		}
	}
	if _, err := tk.FindCheckout("nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("知らないリポ: err = %v, want ErrNotFound", err)
	}
}
