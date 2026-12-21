// Package desktop は画面との境界。Wails のサービス(画面から呼べるメソッド)、画面向けの型、
// エラーの変換、Wails のイベントの発行、エージェントの起動の指定の組み立てを置く。
package desktop

import (
	"context"

	"github.com/kukv/tsumugi/internal/app/session"
	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	appworkspace "github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Deps はサービスが使うユースケース。Warnings は起動時に集めた警告(画面の帯に出す)。
type Deps struct {
	Workspaces *appworkspace.Service
	Tasks      *apptask.Service
	Sessions   *session.Manager
	Settings   *appsettings.Service
	Warnings   []string
}

// Service は画面から呼べるメソッドを持つ Wails のサービス。
// メソッドは画面から来た文字列を値オブジェクトにし、app を呼び、画面向けの型に詰めるだけにする。
// エラーはそのまま返し、code への変換は MarshalError に任せる。
type Service struct {
	d Deps
}

func NewService(d Deps) *Service { return &Service{d: d} }

// ServiceShutdown はアプリの終了時に Wails が呼ぶ。動いているエージェントを全部止める。
func (s *Service) ServiceShutdown() error {
	s.d.Sessions.StopAll()
	return nil
}

// Tree はワークスペースと、その中のタスクとエージェント(いまの状態つき)を返す。
func (s *Service) Tree() ([]WorkspaceView, error) {
	ctx := context.Background()
	ws, err := s.d.Workspaces.List(ctx)
	if err != nil {
		return nil, err
	}
	ts, err := s.d.Tasks.List(ctx)
	if err != nil {
		return nil, err
	}
	return treeView(ws, ts, s.d.Sessions.Status), nil
}

// Warnings は起動時に集めた警告を返す。
func (s *Service) Warnings() []string {
	return append(make([]string, 0, len(s.d.Warnings)), s.d.Warnings...)
}

// GhqRepos は ghq が持つリポジトリのパスを返す。
func (s *Service) GhqRepos() ([]string, error) {
	rs, err := s.d.Workspaces.Repos(context.Background())
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(rs))
	for _, r := range rs {
		out = append(out, r.String())
	}
	return out, nil
}

func (s *Service) CreateWorkspace(name string) error {
	n, err := workspace.NewName(name)
	if err != nil {
		return err
	}
	_, err = s.d.Workspaces.Create(context.Background(), n)
	return err
}

// CreateTask はソロのタスクを作る。作れたら、FirstMessage が空でなければエージェントに送る。
func (s *Service) CreateTask(in CreateTaskInput) (TaskView, error) {
	ctx := context.Background()
	ci, err := createInput(in)
	if err != nil {
		return TaskView{}, err
	}
	t, err := s.d.Tasks.Create(ctx, ci)
	if err != nil {
		return TaskView{}, err
	}
	if in.FirstMessage != "" {
		if err := s.d.Sessions.Send(ctx, t.Agents[0].ID, in.FirstMessage); err != nil {
			return TaskView{}, err
		}
	}
	return taskView(t, s.d.Sessions.Status), nil
}

// createInput は画面の入力を値オブジェクトにする。Base が空ならゼロ値(デフォルトブランチを使う)のまま。
func createInput(in CreateTaskInput) (apptask.CreateInput, error) {
	ws, err := workspace.NewName(in.Workspace)
	if err != nil {
		return apptask.CreateInput{}, err
	}
	name, err := branch.NewName(in.Name)
	if err != nil {
		return apptask.CreateInput{}, err
	}
	r, err := repo.NewPath(in.Repo)
	if err != nil {
		return apptask.CreateInput{}, err
	}
	var base branch.Name
	if in.Base != "" {
		if base, err = branch.NewName(in.Base); err != nil {
			return apptask.CreateInput{}, err
		}
	}
	return apptask.CreateInput{Workspace: ws, Name: name, Repos: []apptask.RepoChoice{{Repo: r, Base: base}}}, nil
}

// Timeline はエージェントの時系列を画面の項目に組んで返す。
func (s *Service) Timeline(agentID string) ([]ItemView, error) {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return nil, err
	}
	items, err := s.d.Sessions.Timeline(context.Background(), id)
	if err != nil {
		return nil, err
	}
	return itemViews(items), nil
}

func (s *Service) Send(agentID, text string) error {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return err
	}
	return s.d.Sessions.Send(context.Background(), id, text)
}

func (s *Service) Interrupt(agentID string) error {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return err
	}
	return s.d.Sessions.Interrupt(context.Background(), id)
}

func (s *Service) RespondPermission(agentID, requestID string, allow bool) error {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return err
	}
	return s.d.Sessions.RespondPermission(context.Background(), id, requestID, allow)
}

// AnswerQuestion は待っている質問(AskUserQuestion)に答える。答えないときは RespondPermission で拒否する。
func (s *Service) AnswerQuestion(agentID, requestID string, answers []AnswerInput) error {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return err
	}
	return s.d.Sessions.AnswerQuestion(context.Background(), id, requestID, answerMap(answers))
}

func (s *Service) OpenInTerminal(agentID string) error {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return err
	}
	return s.d.Sessions.OpenInTerminal(context.Background(), id)
}

func (s *Service) ReturnFromTerminal(agentID string) error {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return err
	}
	return s.d.Sessions.ReturnFromTerminal(context.Background(), id)
}

// CheckClose はタスクを閉じるのを妨げる worktree(未コミット・未 push があるもの)を返す。
func (s *Service) CheckClose(taskID string) ([]BlockerView, error) {
	id, err := task.ParseID(taskID)
	if err != nil {
		return nil, err
	}
	bs, err := s.d.Tasks.CheckClose(context.Background(), id)
	if err != nil {
		return nil, err
	}
	return blockerViews(bs), nil
}

func (s *Service) CloseTask(taskID string) error {
	id, err := task.ParseID(taskID)
	if err != nil {
		return err
	}
	return s.d.Tasks.Close(context.Background(), id)
}

func (s *Service) Settings() (SettingsView, error) {
	st, err := s.d.Settings.Get(context.Background())
	if err != nil {
		return SettingsView{}, err
	}
	return SettingsView{
		TerminalCommand:        st.Terminal.String(),
		DefaultTerminalCommand: settings.DefaultTerminalCommand().String(),
	}, nil
}

func (s *Service) SaveSettings(in SettingsView) error {
	cmd, err := settings.NewTerminalCommand(in.TerminalCommand)
	if err != nil {
		return err
	}
	return s.d.Settings.Save(context.Background(), settings.Settings{Terminal: cmd})
}
