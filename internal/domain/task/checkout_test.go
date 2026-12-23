package task_test

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func mustAbs(t *testing.T, raw string) fspath.Abs {
	t.Helper()
	return fspathtest.Abs(t, raw)
}

// pick は path を本体の絶対パスとして選ぶ。"/" で始まらない path は /ghq/ の下に置く。
func pick(t *testing.T, path string) task.Pick {
	t.Helper()
	if !strings.HasPrefix(path, "/") {
		path = "/ghq/" + path
	}
	r, err := repo.NewPath(fspathtest.Path(path))
	if err != nil {
		t.Fatal(err)
	}
	return task.Pick{Repo: r, RepoDir: r.Dir(), Base: mustBranch(t, "main")}
}

// orchestratedTask は repos を選んだオーケストレーターのいるタスク(名前 feature/x)を作る。
func orchestratedTask(t *testing.T, repos ...string) task.Task {
	t.Helper()
	ws := newWorkspace(t)
	name := mustTaskName(t, "feature/x")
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
		if c.Name.String() != want[i] || c.Worktree.String() != fspathtest.Path("/ws/a/tasks/x/"+want[i]) {
			t.Errorf("checkout[%d] = %s %s, want %s", i, c.Name, c.Worktree, want[i])
		}
	}
	if cs[2].Repo.String() != fspathtest.Path("/ghq/github.com/kukv/tsumugi") || cs[2].RepoDir.String() != fspathtest.Path("/ghq/github.com/kukv/tsumugi") || cs[2].Base.String() != "main" {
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

	// <親フォルダ名>-<name> にしてもぶつかるもの(ホストだけ違う)は、同じ名前を作らずに断る
	if _, err := task.PlanCheckouts(dir, []task.Pick{pick(t, "github.com/kukv/x"), pick(t, "gitlab.com/kukv/x")}); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("ホスト違いの同名: err = %v, want ErrValidation", err)
	}
	// <親フォルダ名>-<name> が、別のリポの名前とぶつかる
	if _, err := task.PlanCheckouts(dir, []task.Pick{pick(t, "github.com/a/x"), pick(t, "github.com/b/x"), pick(t, "github.com/c/a-x")}); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("<親フォルダ名>-<name> と別のリポ: err = %v, want ErrValidation", err)
	}
}

func TestPlanCheckoutsUsesParentOnClash(t *testing.T) {
	taskDir := mustAbs(t, "/ws/a/tasks/x")
	cs, err := task.PlanCheckouts(taskDir, []task.Pick{pick(t, "/a/api"), pick(t, "/b/api")})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"a-api", "b-api"}
	for i, c := range cs {
		if c.Name.String() != want[i] || c.Worktree != taskDir.Join(want[i]) {
			t.Errorf("checkout[%d] = %s %s, want %s", i, c.Name, c.Worktree, want[i])
		}
	}
}

func TestPlanCheckoutsRejectsSameRepoIgnoringCase(t *testing.T) {
	_, err := task.PlanCheckouts(mustAbs(t, "/ws/a/tasks/x"), []task.Pick{pick(t, "/src/API"), pick(t, "/src/api")})
	if !errors.Is(err, domain.ErrValidation) || !strings.Contains(err.Error(), "同じリポジトリを 2 回") {
		t.Errorf("err = %v, want 同じリポジトリを 2 回の ErrValidation", err)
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
		if c.Name.String() != want[i] || c.Worktree.String() != fspathtest.Path("/ws/a/tasks/x/"+want[i]) {
			t.Errorf("checkout[%d] = %s %s, want %s", i, c.Name, c.Worktree, want[i])
		}
	}
	// <親フォルダ名>-<name> にしても大文字と小文字だけが違う
	if _, err := task.PlanCheckouts(mustAbs(t, "/ws/a/tasks/x"), []task.Pick{pick(t, "github.com/kukv/x"), pick(t, "gitlab.com/Kukv/X")}); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("大文字と小文字だけ違う <親フォルダ名>-<name>: err = %v, want ErrValidation", err)
	}
}

func TestFindCheckout(t *testing.T) {
	tk := orchestratedTask(t, "github.com/kukv/br-cluster", "github.com/kukv/zitadel-tf")
	// パスは大文字と小文字、末尾の / が違っても同じリポとして引く
	for _, ref := range []string{"zitadel-tf", fspathtest.Path("/ghq/github.com/kukv/zitadel-tf"), fspathtest.Path("/GHQ/github.com/kukv/Zitadel-tf"), fspathtest.Path("/ghq/github.com/kukv/zitadel-tf/")} {
		c, err := tk.FindCheckout(ref)
		if err != nil || c.Name.String() != "zitadel-tf" {
			t.Errorf("FindCheckout(%q) = %s, %v", ref, c.Name, err)
		}
	}
	if _, err := tk.FindCheckout("nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("知らないリポ: err = %v, want ErrNotFound", err)
	}
}

// soloTask はソロのエージェント(名前はリポ名)が 1 体いるタスクを作る。
func soloTask(t *testing.T, repoPath string) task.Task {
	t.Helper()
	ws := newWorkspace(t)
	name := mustTaskName(t, "feature/x")
	dir := task.DirFor(ws, name)
	p := pick(t, repoPath)
	n := mustName(t, p.Repo.Name())
	a := agent.New(agent.NewID(), n, p.Repo, p.RepoDir, dir.Join(n.String()), mustBranch(t, "feature/x"), p.Base)
	return task.CreateSolo(task.NewID(), ws, name, a)
}

func mustPlanAdded(t *testing.T, tk task.Task, repos ...string) []task.Checkout {
	t.Helper()
	picks := make([]task.Pick, 0, len(repos))
	for _, r := range repos {
		picks = append(picks, pick(t, r))
	}
	cs, err := tk.PlanAdded(picks)
	if err != nil {
		t.Fatal(err)
	}
	return cs
}

func checkoutNames(cs []task.Checkout) []string {
	names := make([]string, 0, len(cs))
	for _, c := range cs {
		names = append(names, c.Name.String())
	}
	return names
}

func TestPlanAddedKeepsExistingName(t *testing.T) {
	solo := soloTask(t, "github.com/kukv/structure")
	cs, err := solo.PlanAdded([]task.Pick{pick(t, "github.com/bright-room/structure"), pick(t, "github.com/kukv/tsumugi")})
	if err != nil {
		t.Fatal(err)
	}
	if got := checkoutNames(cs); !slices.Equal(got, []string{"bright-room-structure", "tsumugi"}) {
		t.Errorf("名前 = %v", got)
	}
	if got := cs[0].Worktree.String(); got != solo.Dir.Join("bright-room-structure").String() {
		t.Errorf("Worktree[0] = %q", got)
	}
	if got := cs[1].Worktree.String(); got != solo.Dir.Join("tsumugi").String() {
		t.Errorf("Worktree[1] = %q", got)
	}
}

func TestPlanAddedBothCollide(t *testing.T) {
	solo := soloTask(t, "github.com/kukv/structure")
	cs := mustPlanAdded(t, solo, "github.com/a/foo", "github.com/b/foo")
	if got := checkoutNames(cs); !slices.Equal(got, []string{"a-foo", "b-foo"}) {
		t.Errorf("名前 = %v", got)
	}
}

func TestPlanAddedRejects(t *testing.T) {
	solo := soloTask(t, "github.com/kukv/structure")
	tests := map[string][]string{
		"今あるリポ":     {"github.com/kukv/structure"},
		"同じリポを 2 回": {"github.com/kukv/tsumugi", "github.com/kukv/tsumugi"},
		// foo がぶつかり、<親フォルダ名>-<name> にしても大文字と小文字を区別せず同じになる
		"足すリポ同士で <親フォルダ名>-<name> も同じ": {"github.com/X/foo", "gitlab.com/x/foo"},
	}
	for name, repos := range tests {
		picks := make([]task.Pick, 0, len(repos))
		for _, r := range repos {
			picks = append(picks, pick(t, r))
		}
		if _, err := solo.PlanAdded(picks); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func TestPlanAddedIgnoresCaseAndOrchestrator(t *testing.T) {
	solo := soloTask(t, "github.com/kukv/structure")
	cs := mustPlanAdded(t, solo, "github.com/x/Structure", "github.com/y/orchestrator")
	if got := checkoutNames(cs); !slices.Equal(got, []string{"x-Structure", "y-orchestrator"}) {
		t.Errorf("名前 = %v", got)
	}
}
