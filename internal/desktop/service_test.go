package desktop

import (
	"context"
	"errors"
	"io"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/app/apptest"
	"github.com/kukv/tsumugi/internal/app/attention"
	"github.com/kukv/tsumugi/internal/app/attention/attentiontest"
	"github.com/kukv/tsumugi/internal/app/orchestration"
	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/app/session/sessiontest"
	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	appworkspace "github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/app/workspace/workspacetest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/domain/workspace"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

// env はインメモリのフェイクで組んだサービスと、その中身。エージェントは最初は動いていない(停止中)。
type env struct {
	s        *Service
	wsRepo   *workspacetest.Repository
	wsDirs   *workspacetest.Dirs
	settings *settingsRepository
	tasks    *tasktest.Repository
	cli      *sessiontest.Adapter
	tl       *sessiontest.Timeline
}

func newEnv(t *testing.T, ws []workspace.Workspace, ts []task.Task, candidates []repo.Candidate, socket io.Closer) *env {
	t.Helper()
	locations := must(settings.NewLocations([]fspath.Abs{must(fspath.NewAbs(fspathtest.Path("/ghq")))}, must(fspath.NewAbs(fspathtest.Path("/ws")))))
	e := &env{
		wsRepo: &workspacetest.Repository{Items: ws}, wsDirs: &workspacetest.Dirs{}, settings: &settingsRepository{saved: settings.Settings{Locations: locations}},
		tasks: &tasktest.Repository{Items: ts}, cli: &sessiontest.Adapter{}, tl: sessiontest.NewTimeline(),
	}
	dirs := tasktest.NewDirs()
	sessions := session.NewManager(session.Deps{
		CLI:       e.cli,
		Agents:    e.tasks,
		Timeline:  e.tl,
		Outbox:    sessiontest.NewOutbox(),
		Publisher: &apptest.Recorder{},
		Commands:  sessiontest.NewCommandStore(),
		Spec: func(_ task.Task, a agent.Agent) session.StartOptions {
			return session.StartOptions{Cwd: a.Worktree}
		},
		Now: time.Now,
	})
	t.Cleanup(sessions.StopAll)
	tasks := apptask.NewService(apptask.Deps{
		Tasks:      e.tasks,
		Workspaces: tasktest.Workspaces{Items: ws},
		Git:        &tasktest.Git{Dirs: dirs, Default: must(branch.NewName("main"))},
		Dirs:       dirs,
		Stopper:    sessions,
		Statuses:   sessions,
		Timeline:   e.tl,
		Outbox:     &tasktest.Outbox{},
		Publisher:  &apptest.Recorder{},
		NewTaskID:  task.NewID,
		NewAgentID: agent.NewID,
	})
	e.s = NewService(Deps{
		Workspaces: appworkspace.NewService(e.wsRepo, e.wsDirs, &workspacetest.RepoScanner{Candidates: candidates}, e.settings, &workspacetest.Tasks{}),
		Settings:   appsettings.NewService(e.settings, &ensureDirs{}, testDefaultTerminal()),
		Tasks:      tasks,
		Sessions:   sessions,
		Orchestration: orchestration.NewService(orchestration.Deps{
			Tasks: e.tasks, Spawner: tasks, Sessions: sessions, Timeline: e.tl, Now: time.Now,
		}),
		Socket:            socket,
		Warnings:          []string{"版が違います"},
		CountRepos:        countRepos,
		SuggestedRepoRoot: must(fspath.NewAbs(fspathtest.Path("/Users/me/ghq"))),
	})
	return e
}

func newService(t *testing.T, ws []workspace.Workspace, ts []task.Task, candidates []repo.Candidate) (*Service, *workspacetest.Repository) {
	e := newEnv(t, ws, ts, candidates, nopCloser{})
	return e.s, e.wsRepo
}

type nopCloser struct{}

// ensureDirs は app/settings.Dirs のフェイク。作ったつもりのフォルダを覚えるだけ。
type ensureDirs struct{ made []fspath.Abs }

func (d *ensureDirs) EnsureDir(_ context.Context, dir fspath.Abs) error {
	d.made = append(d.made, dir)
	return nil
}

// countRepos は /src にリポジトリが 2 つあり、ほかのフォルダは無いものとして数える。
func countRepos(_ context.Context, root fspath.Abs) (bool, int, error) {
	if root.String() == fspathtest.Path("/src") {
		return true, 2, nil
	}
	return false, 0, nil
}

func (nopCloser) Close() error { return nil }

func TestServiceTree(t *testing.T) {
	tk, a := soloTask()
	alpha := workspace.Open(tk.Workspace, must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	s, _ := newService(t, []workspace.Workspace{alpha}, []task.Task{tk}, nil)

	got, err := s.Tree()
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || len(got[0].Tasks) != 1 || len(got[0].Tasks[0].Agents) != 1 {
		t.Fatalf("tree = %+v, want alpha > feature/login > tsumugi", got)
	}
	if ag := got[0].Tasks[0].Agents[0]; ag.ID != a.ID.String() || ag.Status != "stopped" {
		t.Errorf("agent = %+v, want %s stopped", ag, a.ID)
	}
}

func TestServiceRenameTask(t *testing.T) {
	tk, _ := soloTask()
	alpha := workspace.Open(tk.Workspace, must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	s, _ := newService(t, []workspace.Workspace{alpha}, []task.Task{tk}, nil)

	// 付けると表示名が変わり、空にするとタスク名に戻る。Name は作ったときのタスク名のまま
	for _, c := range []struct{ title, want string }{
		{"ログインの修正", "ログインの修正"},
		{"", "feature/login"},
	} {
		if err := s.RenameTask(tk.ID.String(), c.title); err != nil {
			t.Fatal(err)
		}
		tree, err := s.Tree()
		if err != nil {
			t.Fatal(err)
		}
		if got := tree[0].Tasks[0]; got.Title != c.want || got.Name != "feature/login" {
			t.Errorf("RenameTask(%q) のあと Title = %q, Name = %q", c.title, got.Title, got.Name)
		}
	}
}

func TestServiceWarningsReturnsACopy(t *testing.T) {
	s, _ := newService(t, nil, nil, nil)
	got := s.Warnings()
	got[0] = "書き換え"
	if again := s.Warnings(); again[0] != "版が違います" {
		t.Fatalf("warnings = %v, want the original", again)
	}
}

// 選べないリポジトリも、見出しと理由つきで並べる
func TestReposView(t *testing.T) {
	dir := func(raw string) fspath.Abs { return must(fspath.NewAbs(raw)) }
	s, _ := newService(t, nil, nil, []repo.Candidate{
		repo.Judge(dir(fspathtest.Path("/ghq/github.com/kukv/tsumugi")), true),
		repo.Judge(dir(fspathtest.Path("/ghq/github.com/kukv/no-origin")), false),
		repo.Judge(dir(fspathtest.Path("/ghq/github.com/kukv/bad name")), true),
	})
	got, err := s.Repos()
	if err != nil {
		t.Fatal(err)
	}
	sep := string(filepath.Separator)
	label := func(rest string) string { return "ghq" + sep + strings.ReplaceAll(rest, "/", sep) }
	want := []RepoOptionView{
		{Path: fspathtest.Path("/ghq/github.com/kukv/tsumugi"), Name: "tsumugi", Label: label("github.com/kukv/tsumugi"), Problem: ""},
		{Path: fspathtest.Path("/ghq/github.com/kukv/no-origin"), Name: "no-origin", Label: label("github.com/kukv/no-origin"), Problem: "origin がありません"},
		{Path: fspathtest.Path("/ghq/github.com/kukv/bad name"), Name: "bad name", Label: label("github.com/kukv/bad name"), Problem: "フォルダ名に使えない文字があります"},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("repos = %+v, want %+v", got, want)
	}
}

func TestReposViewEmptyIsNotNil(t *testing.T) {
	s, _ := newService(t, nil, nil, nil)
	got, err := s.Repos()
	if err != nil || got == nil {
		t.Fatalf("Repos() = %v, %v, want []", got, err)
	}
}

// 置き場所を保存したら、既存のワークスペースの取り込みを走らせる
func TestSaveLocationsImports(t *testing.T) {
	e := newEnv(t, nil, nil, nil, nopCloser{})
	e.settings.saved = settings.Settings{}

	if err := e.s.SaveLocations(LocationsInput{RepoRoots: []string{}, WorkspaceRoot: fspathtest.Path("/w")}); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("空の RepoRoots: err = %v, want ErrValidation", err)
	}
	if err := e.s.SaveLocations(LocationsInput{RepoRoots: []string{"src"}, WorkspaceRoot: fspathtest.Path("/w")}); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("相対パス: err = %v, want ErrValidation", err)
	}
	if err := e.s.SaveLocations(LocationsInput{RepoRoots: []string{fspathtest.Path("/src")}, WorkspaceRoot: ""}); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("空の WorkspaceRoot: err = %v, want ErrValidation", err)
	}
	if e.wsDirs.ScanCalls != 0 {
		t.Fatalf("断ったのに取り込んだ: %d", e.wsDirs.ScanCalls)
	}

	if err := e.s.SaveLocations(LocationsInput{RepoRoots: []string{fspathtest.Path("/src"), fspathtest.Path("/ghq")}, WorkspaceRoot: fspathtest.Path("/w")}); err != nil {
		t.Fatal(err)
	}
	if e.wsDirs.ScanCalls != 1 || e.wsDirs.ScanRoots[0].String() != fspathtest.Path("/w") {
		t.Fatalf("scan = %d %v, want one scan of /w", e.wsDirs.ScanCalls, e.wsDirs.ScanRoots)
	}
	if !e.wsRepo.ImportedFlag {
		t.Error("取り込み済みになっていない")
	}
	got, err := e.s.Settings()
	if err != nil {
		t.Fatal(err)
	}
	if !got.Ready || !slices.Equal(got.RepoRoots, []string{fspathtest.Path("/src"), fspathtest.Path("/ghq")}) || got.WorkspaceRoot != fspathtest.Path("/w") {
		t.Errorf("settings = %+v, want the saved locations", got)
	}
}

func TestCheckLocation(t *testing.T) {
	s, _ := newService(t, nil, nil, nil)
	tests := []struct {
		path string
		want LocationView
	}{
		{fspathtest.Path("/src"), LocationView{Exists: true, Repos: 2}},
		{fspathtest.Path("/nowhere"), LocationView{Exists: false, Repos: 0}},
	}
	for _, tt := range tests {
		got, err := s.CheckLocation(tt.path)
		if err != nil {
			t.Fatal(err)
		}
		if got != tt.want {
			t.Errorf("CheckLocation(%q) = %+v, want %+v", tt.path, got, tt.want)
		}
	}
	for _, bad := range []string{"", "src"} {
		if _, err := s.CheckLocation(bad); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("CheckLocation(%q) err = %v, want ErrValidation", bad, err)
		}
	}
}

// エージェントの Repo は置き場所からの見出し、RepoPath は本体の絶対パス
func TestServiceTreeUsesLabel(t *testing.T) {
	tk, _ := soloTask()
	alpha := workspace.Open(tk.Workspace, must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	s, _ := newService(t, []workspace.Workspace{alpha}, []task.Task{tk}, nil)
	got, err := s.Tree()
	if err != nil {
		t.Fatal(err)
	}
	ag := got[0].Tasks[0].Agents[0]
	if want := filepath.Join("ghq", "github.com", "kukv", "tsumugi"); ag.Repo != want || ag.RepoPath != fspathtest.Path("/ghq/github.com/kukv/tsumugi") {
		t.Errorf("agent = %+v, want Repo %q", ag, want)
	}
}

func TestServiceCreateWorkspace(t *testing.T) {
	s, wsRepo := newService(t, nil, nil, nil)
	if err := s.CreateWorkspace("alpha"); err != nil {
		t.Fatal(err)
	}
	if len(wsRepo.Items) != 1 || wsRepo.Items[0].Name.String() != "alpha" {
		t.Fatalf("saved = %+v, want alpha", wsRepo.Items)
	}
}

func TestServiceCloseWorkspace(t *testing.T) {
	alpha := workspace.Open(must(workspace.NewName("alpha")), must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	s, _ := newService(t, []workspace.Workspace{alpha}, nil, nil)

	got, err := s.CloseWorkspace("alpha", false)
	if err != nil {
		t.Fatal(err)
	}
	if got.DirKept || got.Dir != "" {
		t.Errorf("got = %+v, want {DirKept:false Dir:\"\"}", got)
	}
	tree, err := s.Tree()
	if err != nil {
		t.Fatal(err)
	}
	if len(tree) != 0 {
		t.Errorf("tree = %+v, want empty", tree)
	}
}

func TestServiceCloseWorkspaceRejectsInvalidName(t *testing.T) {
	s, _ := newService(t, nil, nil, nil)
	if _, err := s.CloseWorkspace("", false); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("err = %v, want ErrValidation", err)
	}
}

// 画面から来た文字列が値オブジェクトにならないときは、app を呼ぶ前に入力の誤りとして返す
func TestServiceRejectsInvalidInput(t *testing.T) {
	s, wsRepo := newService(t, nil, nil, nil)
	valid := CreateTaskInput{Workspace: "alpha", Name: "feature/login", Repos: []RepoInput{{Repo: fspathtest.Path("/ghq/github.com/kukv/tsumugi")}, {Repo: fspathtest.Path("/ghq/github.com/kukv/structure")}}}
	// withRepo は 2 つ目のリポを差し替える(先頭だけでなく、どの項目も確かめることを示す)
	withRepo := func(in CreateTaskInput, r RepoInput) CreateTaskInput {
		in.Repos = []RepoInput{in.Repos[0], r}
		return in
	}
	withName := func(in CreateTaskInput, name string) CreateTaskInput { in.Name = name; return in }
	withWorkspace := func(in CreateTaskInput, w string) CreateTaskInput { in.Workspace = w; return in }

	tests := []struct {
		name string
		call func() error
	}{
		{"CreateWorkspace", func() error { return s.CreateWorkspace("") }},
		{"RenameTask のタスク ID", func() error { return s.RenameTask("x", "名前") }},
		{"RenameTask の名前", func() error { return s.RenameTask(task.NewID().String(), "a\nb") }},
		{"CreateTask のワークスペース", func() error { _, err := s.CreateTask(withWorkspace(valid, "")); return err }},
		{"CreateTask のタスク名", func() error { _, err := s.CreateTask(withName(valid, "a\nb")); return err }},
		{"CreateTask の空のリポ", func() error { _, err := s.CreateTask(withRepo(valid, RepoInput{Repo: ""})); return err }},
		{"CreateTask の形の悪い元のブランチ", func() error {
			_, err := s.CreateTask(withRepo(valid, RepoInput{Repo: fspathtest.Path("/ghq/github.com/kukv/structure"), Base: "a..b"}))
			return err
		}},
		{"Timeline", func() error { _, err := s.Timeline("x"); return err }},
		{"Send", func() error { return s.Send("x", "直して") }},
		{"Interrupt", func() error { return s.Interrupt("x") }},
		{"RespondPermission", func() error { return s.RespondPermission("x", "r1", true) }},
		{"AnswerQuestion", func() error { return s.AnswerQuestion("x", "r1", nil) }},
		{"OpenInTerminal", func() error { return s.OpenInTerminal("x") }},
		{"ReturnFromTerminal", func() error { return s.ReturnFromTerminal("x") }},
		{"CheckClose", func() error { _, err := s.CheckClose("x"); return err }},
		{"CloseTask", func() error { return s.CloseTask("x") }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := tt.call(); !errors.Is(err, domain.ErrValidation) {
				t.Fatalf("err = %v, want ErrValidation", err)
			}
		})
	}
	if len(wsRepo.Items) != 0 {
		t.Errorf("saved %+v, want nothing", wsRepo.Items)
	}
}

func TestCreateInput(t *testing.T) {
	in := CreateTaskInput{Workspace: "alpha", Name: "ログインの callback URL を揃える", Repos: []RepoInput{
		{Repo: fspathtest.Path("/ghq/github.com/kukv/tsumugi")},
		{Repo: fspathtest.Path("/ghq/github.com/kukv/structure"), Base: "develop"},
	}}
	got, err := createInput(in)
	if err != nil {
		t.Fatal(err)
	}
	if got.Workspace.String() != "alpha" || got.Name.String() != "ログインの callback URL を揃える" || len(got.Repos) != 2 {
		t.Fatalf("input = %+v", got)
	}
	if got.Repos[0].Repo.String() != fspathtest.Path("/ghq/github.com/kukv/tsumugi") || !got.Repos[0].Base.IsZero() {
		t.Errorf("repos[0] = %+v, want tsumugi with zero base (デフォルトブランチを使う)", got.Repos[0])
	}
	if got.Repos[1].Repo.String() != fspathtest.Path("/ghq/github.com/kukv/structure") || got.Repos[1].Base.String() != "develop" {
		t.Errorf("repos[1] = %+v, want structure on develop", got.Repos[1])
	}
}

// 最初の指示は、ソロならエージェントに、オーケストレーターのいるタスクならオーケストレーターに送る
func TestServiceCreateTaskSendsFirstMessage(t *testing.T) {
	alpha := workspace.Open(must(workspace.NewName("alpha")), must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	tests := []struct {
		name    string
		repos   []RepoInput
		wantCwd string
	}{
		{"ソロ", []RepoInput{{Repo: fspathtest.Path("/ghq/github.com/kukv/tsumugi")}}, fspathtest.Path("/ws/alpha/tasks/feature-login/tsumugi")},
		{"オーケストレーターのいるタスク", []RepoInput{{Repo: fspathtest.Path("/ghq/github.com/kukv/tsumugi")}, {Repo: fspathtest.Path("/ghq/github.com/kukv/structure")}}, fspathtest.Path("/ws/alpha/tasks/feature-login")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t, []workspace.Workspace{alpha}, nil, nil, nopCloser{})
			tv, err := e.s.CreateTask(CreateTaskInput{Workspace: "alpha", Name: "feature/login", Repos: tt.repos, FirstMessage: "直して"})
			if err != nil {
				t.Fatal(err)
			}
			starts := e.cli.Starts()
			if len(starts) != 1 || starts[0].Cwd.String() != tt.wantCwd {
				t.Fatalf("starts = %+v, want one start in %s", starts, tt.wantCwd)
			}
			if sent := e.cli.Last().Sent(); !slices.Equal(sent, []string{"直して"}) {
				t.Errorf("sent = %v, want [直して]", sent)
			}
			if len(tv.Agents) != 1 || tv.Agents[0].Worktree != tt.wantCwd {
				t.Errorf("agents = %+v, want the one that got the message", tv.Agents)
			}
		})
	}
}

func promoteEnv(t *testing.T) (*env, task.Task) {
	t.Helper()
	tk, _ := soloTask()
	ws := workspace.Open(must(workspace.NewName("alpha")), must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	return newEnv(t, []workspace.Workspace{ws}, []task.Task{tk}, nil, nopCloser{}), tk
}

// 昇格すると、オーケストレーターが先頭に付き、元のエージェントが配下に残る。足すリポは 0 個でもよい
func TestPromoteTask(t *testing.T) {
	for _, repos := range [][]RepoInput{{{Repo: fspathtest.Path("/ghq/github.com/kukv/br-cluster")}}, nil} {
		e, tk := promoteEnv(t)
		res, err := e.s.PromoteTask(PromoteTaskInput{TaskID: tk.ID.String(), Repos: repos, FirstMessage: " 続けて\n"})
		if err != nil {
			t.Fatal(err)
		}
		if res.Warning != "" {
			t.Errorf("warning = %q, want empty", res.Warning)
		}
		agents := res.Task.Agents
		if res.Task.Solo || len(agents) != 2 || agents[0].Role != "orchestrator" || agents[1].ID != tk.Agents[0].ID.String() {
			t.Fatalf("task = %+v, want orchestrator then the original agent", res.Task)
		}
		starts := e.cli.Starts()
		if len(starts) != 1 || starts[0].Cwd.String() != fspathtest.Path("/ws/alpha/tasks/feature-login") {
			t.Fatalf("starts = %+v, want the orchestrator only", starts)
		}
		sent := e.cli.Last().Sent()
		if len(sent) != 2 || sent[1] != "続けて" {
			t.Errorf("sent = %v, want 引き継ぎ then trimmed first message", sent)
		}
	}
}

func TestPromoteTaskErrors(t *testing.T) {
	e, tk := promoteEnv(t)
	orch, _, _ := orchestratedTask()
	e2 := newEnv(t, nil, []task.Task{orch}, nil, nopCloser{})
	tests := []struct {
		name string
		s    *Service
		in   PromoteTaskInput
		want error
	}{
		{"壊れたタスク ID", e.s, PromoteTaskInput{TaskID: "x"}, domain.ErrValidation},
		{"壊れたリポのパス", e.s, PromoteTaskInput{TaskID: tk.ID.String(), Repos: []RepoInput{{Repo: "x"}}}, domain.ErrValidation},
		{"ソロでない", e2.s, PromoteTaskInput{TaskID: orch.ID.String()}, domain.ErrConflict},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := tt.s.PromoteTask(tt.in); !errors.Is(err, tt.want) {
				t.Fatalf("err = %v, want %v", err, tt.want)
			}
		})
	}
	if len(e.cli.Starts()) != 0 || len(e2.cli.Starts()) != 0 {
		t.Error("失敗したのにエージェントが起動した")
	}
}

// 引き継ぎを届けられなくても昇格は取り消せないので、エラーにせず Warning で返す
func TestPromoteTaskWarning(t *testing.T) {
	e, tk := promoteEnv(t)
	e.tl.FailAppend(errors.New("書けません"))
	res, err := e.s.PromoteTask(PromoteTaskInput{TaskID: tk.ID.String(), Repos: []RepoInput{{Repo: fspathtest.Path("/ghq/github.com/kukv/br-cluster")}}})
	if err != nil {
		t.Fatalf("err = %v, want nil", err)
	}
	if want := "オーケストレーターは付きましたが、引き継ぎを渡せませんでした。オーケストレーターの会話で、続きを指示してください"; res.Warning != want {
		t.Errorf("warning = %q", res.Warning)
	}
	if res.Task.Solo || len(res.Task.Agents) != 2 || res.Task.Agents[0].Role != "orchestrator" {
		t.Errorf("task = %+v, want promoted", res.Task)
	}
}

// 利用者がオーケストレーターのいるタスクのエージェントに送ると、オーケストレーターにも知らせる(orchestration.Service.SendFromUser)
func TestServiceSendTellsOrchestrator(t *testing.T) {
	tk, o, a := orchestratedTask()
	e := newEnv(t, nil, []task.Task{tk}, nil, nopCloser{})

	if err := e.s.Send(a.ID.String(), "直して"); err != nil {
		t.Fatal(err)
	}
	var cwds []string
	for _, st := range e.cli.Starts() {
		cwds = append(cwds, st.Cwd.String())
	}
	if want := []string{a.Worktree.String(), o.Worktree.String()}; !slices.Equal(cwds, want) {
		t.Fatalf("started in %v, want %v (エージェント、続けてオーケストレーター)", cwds, want)
	}
}

// recordingSocket は Close が呼ばれた時点で、エージェントのプロセスが止められた回数を記録する。
type recordingSocket struct {
	proc         func() *sessiontest.Process
	closed       bool
	stopsAtClose int
}

func (r *recordingSocket) Close() error {
	r.closed = true
	r.stopsAtClose = r.proc().Stops()
	return nil
}

// 終了時はソケットを閉じてからエージェントを止める(終了の途中に届いた ws_msg でプロセスを起こさないため)
func TestServiceShutdownClosesSocketFirst(t *testing.T) {
	tk, a := soloTask()
	sock := &recordingSocket{}
	e := newEnv(t, nil, []task.Task{tk}, nil, sock)
	sock.proc = e.cli.Last
	if err := e.s.Send(a.ID.String(), "直して"); err != nil {
		t.Fatal(err)
	}

	if err := e.s.ServiceShutdown(); err != nil {
		t.Fatal(err)
	}
	if !sock.closed || sock.stopsAtClose != 0 {
		t.Fatalf("closed = %v, stops at close = %d, want closed before any stop", sock.closed, sock.stopsAtClose)
	}
	if got := e.cli.Last().Stops(); got != 1 {
		t.Errorf("stops = %d, want 1", got)
	}
}

// 見ている会話の確認は通知しない。空の ID は「見ている会話なし」なので、また通知する
func TestSetViewing(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		tk, a := soloTask()
		log := &attentiontest.Log{}
		w := attention.NewWatcher(attention.Deps{
			Tasks:    &tasktest.Repository{Items: []task.Task{tk}},
			Notifier: &attentiontest.Notifier{Log: log},
			Badge:    &attentiontest.Badge{Log: log},
			Focused:  func() bool { return true },
		})
		w.Start()
		defer w.Close()
		s := NewService(Deps{Attention: w})
		ask := func(requestID string) {
			w.Publish(app.AgentEventAppended{Agent: a.ID, Event: timeline.Event{Kind: timeline.KindPermission, RequestID: requestID, ToolName: "Bash"}})
			synctest.Wait()
		}

		if err := s.SetViewing(a.ID.String()); err != nil {
			t.Fatal(err)
		}
		ask("r1")
		// 壊れた ID は断り、見ている会話は変えない
		if err := s.SetViewing("x"); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("SetViewing(x) = %v, want ErrValidation", err)
		}
		ask("r2")
		if err := s.SetViewing(""); err != nil {
			t.Fatal(err)
		}
		ask("r3")

		var notified []string
		for _, c := range log.Calls() {
			if c.Method == "Notify" {
				notified = append(notified, c.Notice.Request.RequestID)
			}
		}
		if want := []string{"r3"}; !slices.Equal(notified, want) {
			t.Fatalf("notified = %v, want %v", notified, want)
		}
	})
}
