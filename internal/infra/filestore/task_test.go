package filestore_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

func repoPath(t *testing.T, raw string) repo.Path {
	t.Helper()
	p, err := repo.NewPath(fspathtest.Path(raw))
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func agentName(t *testing.T, raw string) agent.Name {
	t.Helper()
	n, err := agent.NewName(raw)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func sessionID(t *testing.T, raw string) agent.SessionID {
	t.Helper()
	s, err := agent.NewSessionID(raw)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// newOrchestratedTask はセッション ID つきのオーケストレーター、チェックアウト 2 つ、
// 1 つ目のチェックアウトで動くエージェント 1 体のタスクを返す。
func newOrchestratedTask(t *testing.T) task.Task {
	t.Helper()
	ws := newWorkspace(t)
	name, br := taskName(t, "x を足す"), branchName(t, "feat/x")
	dir := task.DirFor(ws, name)
	cs := []task.Checkout{
		{
			Name: agentName(t, "tsumugi"), Repo: repoPath(t, "/ghq/github.com/kukv/tsumugi"), RepoDir: abs(t, fspathtest.Path("/g/tsumugi")),
			Worktree: dir.Join("tsumugi"), Base: branchName(t, "main"),
		},
		{
			Name: agentName(t, "structure"), Repo: repoPath(t, "/ghq/github.com/kukv/structure"), RepoDir: abs(t, fspathtest.Path("/g/structure")),
			Worktree: dir.Join("structure"), Base: branchName(t, "develop"),
		},
	}
	o := agent.NewOrchestrator(agent.NewID(), dir).WithSession(sessionID(t, "sess-o"))
	tk := task.CreateOrchestrated(task.NewID(), ws, name, o, cs)
	a := agent.New(agent.NewID(), cs[0].Name, cs[0].Repo, cs[0].RepoDir, cs[0].Worktree, br, cs[0].Base)
	tk = tk.WithBranch(br)
	tk.Agents = append(tk.Agents, a)
	return tk
}

func TestLoadSoloMVPState(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("testdata", "state-solo-mvp.json"))
	if err != nil {
		t.Fatal(err)
	}
	b = []byte(jsonPaths(string(b)))
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "state.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	list, err := open(t, abs(t, dir)).Tasks().List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 {
		t.Fatalf("タスクの数 = %d", len(list))
	}
	got := list[0]
	if !got.IsSolo() {
		t.Errorf("Mode = %q", got.Mode)
	}
	if len(got.Agents) != 1 || got.Agents[0].Role != agent.RoleAgent {
		t.Errorf("Agents = %+v", got.Agents)
	}
	if !reflect.DeepEqual(got.Orchestrator, agent.Agent{}) {
		t.Errorf("Orchestrator がゼロ値でない: %+v", got.Orchestrator)
	}
	if len(got.Checkouts) != 0 {
		t.Errorf("Checkouts = %+v", got.Checkouts)
	}
}

func TestPromoteSoloMVPStateRoundTrip(t *testing.T) {
	ctx := context.Background()
	b, err := os.ReadFile(filepath.Join("testdata", "state-solo-mvp.json"))
	if err != nil {
		t.Fatal(err)
	}
	b = []byte(jsonPaths(string(b)))
	dir := abs(t, t.TempDir())
	if err := os.WriteFile(filepath.Join(dir.String(), "state.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	list, err := open(t, dir).Tasks().List(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("List = %v, %v", list, err)
	}
	solo := list[0]
	o := agent.NewOrchestrator(agent.NewID(), solo.Dir).WithSession(sessionID(t, "sess-o"))
	want, err := solo.Promote(o, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := open(t, dir).Tasks().Save(ctx, want); err != nil {
		t.Fatal(err)
	}

	got, err := open(t, dir).Tasks().Find(ctx, solo.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !got.IsOrchestrated() || got.Orchestrator.ID != o.ID {
		t.Errorf("Mode = %q, Orchestrator = %v", got.Mode, got.Orchestrator.ID)
	}
	if !reflect.DeepEqual(got.Checkouts, want.Checkouts) || len(got.Checkouts) != 1 || got.Checkouts[0].Worktree != solo.Agents[0].Worktree {
		t.Errorf("Checkouts = %+v", got.Checkouts)
	}
	byOrch, err := open(t, dir).Tasks().FindByAgent(ctx, o.ID)
	if err != nil || byOrch.ID != solo.ID {
		t.Errorf("FindByAgent(オーケストレーター) = %v, %v", byOrch.ID, err)
	}
}

func TestSaveOrchestratedRoundTrip(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	want := newOrchestratedTask(t)
	if err := open(t, dir).Tasks().Save(ctx, want); err != nil {
		t.Fatal(err)
	}
	got, err := open(t, dir).Tasks().Find(ctx, want.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
	if sid, ok := got.Orchestrator.Session(); !ok || sid.String() != "sess-o" {
		t.Fatalf("オーケストレーターのセッション ID = %v, %v", sid, ok)
	}
}

func TestFindByAgentFindsOrchestrator(t *testing.T) {
	ctx := context.Background()
	s := open(t, abs(t, t.TempDir()))
	if err := s.Tasks().Save(ctx, newTask(t)); err != nil {
		t.Fatal(err)
	}
	want := newOrchestratedTask(t)
	if err := s.Tasks().Save(ctx, want); err != nil {
		t.Fatal(err)
	}
	got, err := s.Tasks().FindByAgent(ctx, want.Orchestrator.ID)
	if err != nil || got.ID != want.ID {
		t.Fatalf("FindByAgent = %v, %v", got.ID, err)
	}
}

// setSession は tk の id のメンバーにセッション ID を持たせたコピーを返す。
func setSession(tk task.Task, id agent.ID, sid agent.SessionID) (task.Task, error) {
	a, err := tk.Agent(id)
	if err != nil {
		return task.Task{}, err
	}
	return tk.ReplaceAgent(a.WithSession(sid))
}

func TestUpdateIsAtomic(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	s := open(t, dir)
	tk := newOrchestratedTask(t)
	if err := s.Tasks().Save(ctx, tk); err != nil {
		t.Fatal(err)
	}
	const n = 50
	members := []agent.ID{tk.Orchestrator.ID, tk.Agents[0].ID}
	var wg sync.WaitGroup
	for _, id := range members {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range n {
				sid, err := agent.NewSessionID(fmt.Sprintf("%s-%d", id, i))
				if err != nil {
					t.Error(err)
					return
				}
				if _, err := s.Tasks().Update(ctx, tk.ID, func(cur task.Task) (task.Task, error) {
					return setSession(cur, id, sid)
				}); err != nil {
					t.Error(err)
					return
				}
			}
		}()
	}
	wg.Wait()
	got, err := open(t, dir).Tasks().Find(ctx, tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range members {
		a, err := got.Agent(id)
		if err != nil {
			t.Fatal(err)
		}
		if sid, _ := a.Session(); sid.String() != fmt.Sprintf("%s-%d", id, n-1) {
			t.Errorf("%s のセッション ID = %q", a.Name, sid)
		}
	}
}

func TestUpdateErrorWritesNothing(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := open(t, abs(t, dir))
	tk := newOrchestratedTask(t)
	if err := s.Tasks().Save(ctx, tk); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "state.json")
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	boom := errors.New("boom")
	_, err = s.Tasks().Update(ctx, tk.ID, func(cur task.Task) (task.Task, error) {
		cur.Agents = nil
		return cur, boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("Update = %v", err)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("fn がエラーを返したのに state.json が変わった")
	}
	got, err := s.Tasks().Find(ctx, tk.ID)
	if err != nil || !reflect.DeepEqual(got, tk) {
		t.Fatalf("Find = %+v, %v", got, err)
	}
}

func TestUpdateMissingIsNotFound(t *testing.T) {
	s := open(t, abs(t, t.TempDir()))
	_, err := s.Tasks().Update(context.Background(), task.NewID(), func(cur task.Task) (task.Task, error) {
		t.Fatal("無いタスクで fn が呼ばれた")
		return cur, nil
	})
	if !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("Update = %v", err)
	}
}

func TestTaskTitleRoundTrip(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := open(t, abs(t, dir))
	untitled := newTask(t)
	if err := s.Tasks().Save(ctx, untitled); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(b, []byte(`"title"`)) {
		t.Errorf("付けていないのに title がある: %s", b)
	}
	// title の無い行(今までのファイル)は「付けていない」になる
	got, err := open(t, abs(t, dir)).Tasks().Find(ctx, untitled.ID)
	if err != nil || !got.Title.IsZero() {
		t.Fatalf("Find = %q, %v", got.Title, err)
	}

	title, err := task.NewTitle("ログインの修正")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Tasks().Save(ctx, untitled.Rename(title)); err != nil {
		t.Fatal(err)
	}
	got, err = open(t, abs(t, dir)).Tasks().Find(ctx, untitled.ID)
	if err != nil || got.Title != title {
		t.Fatalf("Find = %q, %v", got.Title, err)
	}
}

func TestTaskBranchRoundTrip(t *testing.T) {
	ctx := context.Background()
	repo := open(t, abs(t, t.TempDir())).Tasks()
	undecided := newOrchestratedTask(t)
	undecided.Agents = []agent.Agent{}
	undecided.Branch = branch.Name{}
	decided := newOrchestratedTask(t)
	decided.Branch = branchName(t, "align-url")
	for _, want := range []task.Task{undecided, decided} {
		if err := repo.Save(ctx, want); err != nil {
			t.Fatal(err)
		}
		got, err := repo.Find(ctx, want.ID)
		if err != nil || got.Branch != want.Branch {
			t.Errorf("Branch = %q, %v, want %q", got.Branch, err, want.Branch)
		}
	}
}

func TestLegacyTaskBranch(t *testing.T) {
	solo, err := os.ReadFile(filepath.Join("testdata", "state-solo-mvp.json"))
	if err != nil {
		t.Fatal(err)
	}
	solo = []byte(jsonPaths(string(solo)))
	// branch を持たない前の版のオーケストレーターのタスク
	orchestrated := func(agents string) []byte {
		return []byte(jsonPaths(`{"version":1,"tasks":[{"id":"019b4a10-0000-7000-8000-000000000001","workspace":"alpha","name":"fix/login",` +
			`"dir":"/ws/alpha/tasks/fix-login","mode":"orchestrated",` +
			`"orchestrator":{"id":"019b4a10-0000-7000-8000-000000000003","role":"orchestrator","name":"orchestrator","worktree":"/ws/alpha/tasks/fix-login"},` +
			`"agents":[` + agents + `]}]}`))
	}
	worker := `{"id":"019b4a10-0000-7000-8000-000000000002","name":"app","repo":"github.com/example/app","repoDir":"/ghq/github.com/example/app",` +
		`"worktree":"/ws/alpha/tasks/fix-login/app","branch":"fix/login-2","base":"main"}`
	tests := map[string]struct {
		state []byte
		want  string
	}{
		"ソロ": {state: solo, want: "fix/login"},
		"エージェントがいればタスク名":      {state: orchestrated(worker), want: "fix/login"},
		"エージェントがいなければ決まっていない": {state: orchestrated(""), want: ""},
	}
	for name, tc := range tests {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "state.json"), tc.state, 0o600); err != nil {
				t.Fatal(err)
			}
			tasks, err := open(t, abs(t, dir)).Tasks().List(context.Background())
			if err != nil || len(tasks) != 1 {
				t.Fatalf("tasks = %v, %v", tasks, err)
			}
			if got := tasks[0].Branch.String(); got != tc.want {
				t.Errorf("Branch = %q, want %q", got, tc.want)
			}
		})
	}
}

// 前の版は "/" だけを "-" にしたディレクトリを作っていた。名前から組み直さず、保存した場所を使う。
func TestTaskDirIsReadAsStored(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	tk := newTask(t)
	tk.Name = taskName(t, "fix/#12")
	tk.Dir = abs(t, fspathtest.Path("/w/main/tasks/fix-#12"))
	if err := open(t, dir).Tasks().Save(ctx, tk); err != nil {
		t.Fatal(err)
	}
	got, err := open(t, dir).Tasks().Find(ctx, tk.ID)
	if err != nil || got.Dir != tk.Dir {
		t.Fatalf("Dir = %s, %v, want %s", got.Dir, err, tk.Dir)
	}
}

func TestAgentWithoutBranchRoundTrip(t *testing.T) {
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	want := newTask(t)
	want.Agents[0].Branch = branch.Name{}
	want.Branch = branch.Name{}
	if err := open(t, dir).Tasks().Save(ctx, want); err != nil {
		t.Fatal(err)
	}
	got, err := open(t, dir).Tasks().Find(ctx, want.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestLegacyInTerminalAgentLoadsAsStopped(t *testing.T) {
	// 前の版が "inTerminal": true を書いたエージェントが残っていても、読めてセッション ID が残る(再開できる)
	ctx := context.Background()
	dir := abs(t, t.TempDir())
	body := jsonPaths(`{"version":2,"tasks":[{"id":"019b4a10-0000-7000-8000-000000000001","workspace":"alpha","name":"fix/login","branch":"fix/login",` +
		`"dir":"/ws/alpha/tasks/fix-login","mode":"solo",` +
		`"agents":[{"id":"019b4a10-0000-7000-8000-000000000002","name":"app","repo":"/ghq/github.com/example/app","repoDir":"/ghq/github.com/example/app",` +
		`"worktree":"/ws/alpha/tasks/fix-login/app","branch":"fix/login","base":"main","sessionId":"sess-a","inTerminal":true}]}]}`)
	if err := os.WriteFile(dir.Join("state.json").String(), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	taskID, err := task.ParseID("019b4a10-0000-7000-8000-000000000001")
	if err != nil {
		t.Fatal(err)
	}
	agentID, err := agent.ParseID("019b4a10-0000-7000-8000-000000000002")
	if err != nil {
		t.Fatal(err)
	}

	got, err := open(t, dir).Tasks().Find(ctx, taskID)
	if err != nil {
		t.Fatal(err)
	}
	a, err := got.Agent(agentID)
	if err != nil {
		t.Fatal(err)
	}
	if sid, ok := a.Session(); !ok || sid.String() != "sess-a" {
		t.Fatalf("セッション ID = %q, %v", sid, ok)
	}
}
