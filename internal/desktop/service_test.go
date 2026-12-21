package desktop

import (
	"errors"
	"slices"
	"testing"

	"github.com/kukv/tsumugi/internal/app/session"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	"github.com/kukv/tsumugi/internal/app/task/tasktest"
	appworkspace "github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/app/workspace/workspacetest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// newService はインメモリのフェイクで組んだサービスを返す。エージェントは動いていない(停止中)。
func newService(ws []workspace.Workspace, ts []task.Task, ghq []repo.Path) (*Service, *workspacetest.Repository) {
	wsRepo := &workspacetest.Repository{Items: ws}
	return NewService(Deps{
		Workspaces: appworkspace.NewService(wsRepo, &workspacetest.Dirs{Root: must(fspath.NewAbs("/ws"))}, workspacetest.Ghq{Repos: ghq}),
		Tasks:      apptask.NewService(apptask.Deps{Tasks: &tasktest.Repository{Items: ts}}),
		Sessions:   session.NewManager(session.Deps{}),
		Warnings:   []string{"版が違います"},
	}), wsRepo
}

func TestServiceTree(t *testing.T) {
	tk, a := soloTask()
	alpha := workspace.Open(tk.Workspace, must(fspath.NewAbs("/ws/alpha")), nil)
	s, _ := newService([]workspace.Workspace{alpha}, []task.Task{tk}, nil)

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

func TestServiceWarningsReturnsACopy(t *testing.T) {
	s, _ := newService(nil, nil, nil)
	got := s.Warnings()
	got[0] = "書き換え"
	if again := s.Warnings(); again[0] != "版が違います" {
		t.Fatalf("warnings = %v, want the original", again)
	}
}

func TestServiceGhqRepos(t *testing.T) {
	s, _ := newService(nil, nil, []repo.Path{must(repo.NewPath("github.com/kukv/tsumugi")), must(repo.NewPath("github.com/kukv/structure"))})
	got, err := s.GhqRepos()
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"github.com/kukv/tsumugi", "github.com/kukv/structure"}; !slices.Equal(got, want) {
		t.Fatalf("repos = %v, want %v", got, want)
	}
}

func TestServiceCreateWorkspace(t *testing.T) {
	s, wsRepo := newService(nil, nil, nil)
	if err := s.CreateWorkspace("alpha"); err != nil {
		t.Fatal(err)
	}
	if len(wsRepo.Items) != 1 || wsRepo.Items[0].Name.String() != "alpha" {
		t.Fatalf("saved = %+v, want alpha", wsRepo.Items)
	}
}

// 画面から来た文字列が値オブジェクトにならないときは、app を呼ぶ前に入力の誤りとして返す
func TestServiceRejectsInvalidInput(t *testing.T) {
	s, wsRepo := newService(nil, nil, nil)
	valid := CreateTaskInput{Workspace: "alpha", Name: "feature/login", Repo: "github.com/kukv/tsumugi"}
	withBase := func(in CreateTaskInput, base string) CreateTaskInput { in.Base = base; return in }
	withName := func(in CreateTaskInput, name string) CreateTaskInput { in.Name = name; return in }
	withRepo := func(in CreateTaskInput, r string) CreateTaskInput { in.Repo = r; return in }
	withWorkspace := func(in CreateTaskInput, w string) CreateTaskInput { in.Workspace = w; return in }

	tests := []struct {
		name string
		call func() error
	}{
		{"CreateWorkspace", func() error { return s.CreateWorkspace("") }},
		{"CreateTask のワークスペース", func() error { _, err := s.CreateTask(withWorkspace(valid, "")); return err }},
		{"CreateTask のブランチ名", func() error { _, err := s.CreateTask(withName(valid, "a..b")); return err }},
		{"CreateTask のリポ", func() error { _, err := s.CreateTask(withRepo(valid, "")); return err }},
		{"CreateTask の元のブランチ", func() error { _, err := s.CreateTask(withBase(valid, "a..b")); return err }},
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
	in := CreateTaskInput{Workspace: "alpha", Name: "feature/login", Repo: "github.com/kukv/tsumugi"}
	got, err := createInput(in)
	if err != nil {
		t.Fatal(err)
	}
	if got.Workspace.String() != "alpha" || got.Name.String() != "feature/login" || len(got.Repos) != 1 || got.Repos[0].Repo.String() != "github.com/kukv/tsumugi" {
		t.Fatalf("input = %+v", got)
	}
	if !got.Repos[0].Base.IsZero() {
		t.Errorf("base = %q, want zero (デフォルトブランチを使う)", got.Repos[0].Base)
	}

	in.Base = "develop"
	if got, err = createInput(in); err != nil || got.Repos[0].Base.String() != "develop" {
		t.Errorf("input = %+v, err = %v, want base develop", got, err)
	}
}
