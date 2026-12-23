// Package desktop は画面との境界。Wails のサービス(画面から呼べるメソッド)、画面向けの型、
// エラーの変換、Wails のイベントの発行、エージェントの起動の指定の組み立てを置く。
package desktop

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/kukv/tsumugi/internal/app/attention"
	"github.com/kukv/tsumugi/internal/app/orchestration"
	appoutcome "github.com/kukv/tsumugi/internal/app/outcome"
	"github.com/kukv/tsumugi/internal/app/session"
	appsettings "github.com/kukv/tsumugi/internal/app/settings"
	apptask "github.com/kukv/tsumugi/internal/app/task"
	appworkspace "github.com/kukv/tsumugi/internal/app/workspace"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/settings"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Deps はサービスが使うユースケース。Socket は ws のソケットの待ち受けで、終了時にエージェントより先に閉じる。
// Socket は必須(待ち受けていないときは何もしない io.Closer を渡す)。
// Warnings は起動時に集めた警告(画面の帯に出す)。
// CountRepos はフォルダがあるかと、その下のリポジトリの数を返す(infra/reposcan。desktop は infra を import しないので関数で受ける)。
// SuggestedRepoRoot はリポジトリの置き場所の候補として出す ghq root(分からなければゼロ値)。
type Deps struct {
	Workspaces    *appworkspace.Service
	Tasks         *apptask.Service
	Sessions      *session.Manager
	Orchestration *orchestration.Service
	Outcomes      *appoutcome.Service
	Settings      *appsettings.Service
	Attention     *attention.Watcher
	Socket        io.Closer
	Warnings      []string

	CountRepos        func(ctx context.Context, root fspath.Abs) (exists bool, repos int, err error)
	SuggestedRepoRoot fspath.Abs
}

// Service は画面から呼べるメソッドを持つ Wails のサービス。
// メソッドは画面から来た文字列を値オブジェクトにし、app を呼び、画面向けの型に詰めるだけにする。
// エラーはそのまま返し、code への変換は MarshalError に任せる。
type Service struct {
	d Deps
}

func NewService(d Deps) *Service { return &Service{d: d} }

// ServiceShutdown はアプリの終了時に Wails が呼ぶ。ws のソケットを閉じてから、動いているエージェントを全部止める
// (先に止めると、終了の途中に届いた ws_msg が止めたプロセスを起こし直す)。
func (s *Service) ServiceShutdown() error {
	if err := s.d.Socket.Close(); err != nil {
		slog.Error("ws のソケットを閉じられません", "err", err)
	}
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
	roots, err := s.repoRoots(ctx)
	if err != nil {
		return nil, err
	}
	return treeView(ws, ts, s.d.Sessions.Status, roots), nil
}

// repoRoots は今の設定のリポジトリの置き場所を返す(見出しに使う。置き場所を変えても古い見出しが残らないよう毎回読む)。
func (s *Service) repoRoots(ctx context.Context) ([]fspath.Abs, error) {
	st, err := s.d.Settings.Get(ctx)
	if err != nil {
		return nil, err
	}
	return st.Locations.RepoRoots, nil
}

// rootsOrNone は repoRoots と同じだが、読めなければログに残して空を返す(見出しは絶対パスになる)。
// 作る・昇格するのは済んだあとなので、見出しのためだけに失敗にしない(やり直すと二重に作るため)。
func (s *Service) rootsOrNone(ctx context.Context) []fspath.Abs {
	roots, err := s.repoRoots(ctx)
	if err != nil {
		slog.Error("見出しに使う設定を読めません", "err", err)
	}
	return roots
}

// Warnings は起動時に集めた警告を返す。
func (s *Service) Warnings() []string {
	return append(make([]string, 0, len(s.d.Warnings)), s.d.Warnings...)
}

// Repos はリポジトリの置き場所の下で見つかったリポジトリを、選べないものも理由つきで返す。置き場所が決まる前は空。
func (s *Service) Repos() ([]RepoOptionView, error) {
	ctx := context.Background()
	cs, err := s.d.Workspaces.Repos(ctx)
	if err != nil {
		return nil, err
	}
	roots, err := s.repoRoots(ctx)
	if err != nil {
		return nil, err
	}
	return repoOptionViews(cs, roots), nil
}

func (s *Service) CreateWorkspace(name string) error {
	n, err := workspace.NewName(name)
	if err != nil {
		return err
	}
	_, err = s.d.Workspaces.Create(context.Background(), n)
	return err
}

// CloseWorkspace はワークスペースを閉じる。removeDir のとき、ディレクトリの中がリンクだけなら消す。
// ほかのファイルがあって消さなかったときは、DirKept を true にして Dir にそのパスを入れる。
func (s *Service) CloseWorkspace(name string, removeDir bool) (WorkspaceClosedView, error) {
	ctx := context.Background()
	n, err := workspace.NewName(name)
	if err != nil {
		return WorkspaceClosedView{}, err
	}
	w, err := s.d.Workspaces.Find(ctx, n)
	if err != nil {
		return WorkspaceClosedView{}, err
	}
	dirKept, err := s.d.Workspaces.Close(ctx, n, removeDir)
	if err != nil {
		return WorkspaceClosedView{}, err
	}
	out := WorkspaceClosedView{DirKept: dirKept}
	if dirKept {
		out.Dir = w.Dir.String()
	}
	return out, nil
}

// CreateTask はタスクを作る。リポが 1 つならソロ、2 つ以上ならオーケストレーターのいるタスクになる。
// 作れたら、FirstMessage が空でなければ、ソロならエージェントに、そうでなければオーケストレーターに送る。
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
		// Members の先頭は、ソロならエージェント、そうでなければオーケストレーター
		if err := s.d.Sessions.Send(ctx, t.Members()[0].ID, in.FirstMessage); err != nil {
			return TaskView{}, err
		}
	}
	return taskView(t, s.d.Sessions.Status, s.rootsOrNone(ctx)), nil
}

// createInput は画面の入力を値オブジェクトにする。Base が空ならゼロ値(デフォルトブランチを使う)のまま。
func createInput(in CreateTaskInput) (apptask.CreateInput, error) {
	ws, err := workspace.NewName(in.Workspace)
	if err != nil {
		return apptask.CreateInput{}, err
	}
	name, err := task.NewName(in.Name)
	if err != nil {
		return apptask.CreateInput{}, err
	}
	repos, err := repoChoices(in.Repos)
	if err != nil {
		return apptask.CreateInput{}, err
	}
	return apptask.CreateInput{Workspace: ws, Name: name, Repos: repos}, nil
}

// repoChoices は画面で選んだリポを値オブジェクトにする。Base が空ならゼロ値(デフォルトブランチを使う)のまま。
func repoChoices(in []RepoInput) ([]apptask.RepoChoice, error) {
	repos := make([]apptask.RepoChoice, 0, len(in))
	for _, ri := range in {
		r, err := repo.NewPath(ri.Repo)
		if err != nil {
			return nil, err
		}
		var base branch.Name
		if ri.Base != "" {
			if base, err = branch.NewName(ri.Base); err != nil {
				return nil, err
			}
		}
		repos = append(repos, apptask.RepoChoice{Repo: r, Base: base})
	}
	return repos, nil
}

// PromoteTask はソロのタスクを、オーケストレーターのいるタスクに昇格する。足すリポは 0 個でもよい。
// 昇格できたら、オーケストレーターに引き継ぎと最初の指示(空なら送らない)を届ける。
// 引き継ぎを届けられなくても昇格は取り消せない(もう一度昇格できない)ので、エラーにせず、その旨を Warning に入れて成功で返す。
func (s *Service) PromoteTask(in PromoteTaskInput) (PromoteResultView, error) {
	ctx := context.Background()
	id, err := task.ParseID(in.TaskID)
	if err != nil {
		return PromoteResultView{}, err
	}
	repos, err := repoChoices(in.Repos)
	if err != nil {
		return PromoteResultView{}, err
	}
	t, err := s.d.Tasks.Promote(ctx, apptask.PromoteInput{Task: id, Repos: repos})
	if err != nil {
		return PromoteResultView{}, err
	}
	res := PromoteResultView{}
	if err := s.d.Orchestration.Handoff(ctx, t, strings.TrimSpace(in.FirstMessage)); err != nil {
		slog.Error("昇格したタスクに引き継げませんでした", "task", t.ID.String(), "err", err)
		res.Warning = handoffWarning(err)
	}
	res.Task = taskView(t, s.d.Sessions.Status, s.rootsOrNone(ctx))
	return res, nil
}

// handoffWarning は引き継ぎの失敗を、利用者に見せる文にする(原因はログだけに残す)。
func handoffWarning(err error) string {
	var he *orchestration.HandoffError
	if errors.As(err, &he) {
		return he.UserMessage()
	}
	return (&orchestration.HandoffError{What: "引き継ぎ"}).UserMessage()
}

// RenameTask はタスクの表示名を変える。空(空白だけ)なら表示名を消し、作ったときのタスク名の表示に戻す。
func (s *Service) RenameTask(taskID, title string) error {
	id, err := task.ParseID(taskID)
	if err != nil {
		return err
	}
	t, err := task.NewTitle(title)
	if err != nil {
		return err
	}
	return s.d.Tasks.Rename(context.Background(), id, t)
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

// Commands はエージェントで使えるスラッシュコマンドとスキルを返す。自分の一覧が無ければ最後に取れた一覧、それも無ければ空。
func (s *Service) Commands(agentID string) ([]CommandView, error) {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return nil, err
	}
	return commandViews(s.d.Sessions.Commands(context.Background(), id)), nil
}

// Send は利用者が書いたメッセージをエージェント(かオーケストレーター)に送る。
// オーケストレーターのいるタスクのエージェントに送ったときは、オーケストレーターにも知らせる。
func (s *Service) Send(agentID, text string) error {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return err
	}
	return s.d.Orchestration.SendFromUser(context.Background(), id, text)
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

// SetViewing は画面が出している会話を伝える。空なら、どの会話も出していない。見ている会話の返事待ちは通知しない。
func (s *Service) SetViewing(agentID string) error {
	if agentID == "" {
		s.d.Attention.SetViewing(agent.ID{}, false)
		return nil
	}
	id, err := agent.ParseID(agentID)
	if err != nil {
		return err
	}
	s.d.Attention.SetViewing(id, true)
	return nil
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

// Changes はエージェントのブランチの差分の量を返す。
func (s *Service) Changes(agentID string) (ChangesView, error) {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return ChangesView{}, err
	}
	c, err := s.d.Outcomes.Changes(context.Background(), id)
	if err != nil {
		return ChangesView{}, err
	}
	return changesView(c), nil
}

// PullRequest はエージェントのブランチの PR と、レビューと CI の状況を返す。無ければ Exists が false。
func (s *Service) PullRequest(agentID string) (PullRequestView, error) {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return PullRequestView{}, err
	}
	pr, presence, err := s.d.Outcomes.PullRequest(context.Background(), id)
	if err != nil {
		return PullRequestView{}, err
	}
	return pullRequestView(pr, presence), nil
}

// CreatePullRequest はエージェントのブランチを push して PR を作る。
func (s *Service) CreatePullRequest(agentID string) error {
	id, err := agent.ParseID(agentID)
	if err != nil {
		return err
	}
	return s.d.Outcomes.CreatePullRequest(context.Background(), id)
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
	roots := make([]string, 0, len(st.Locations.RepoRoots))
	for _, r := range st.Locations.RepoRoots {
		roots = append(roots, r.String())
	}
	return SettingsView{
		TerminalCommand:        st.Terminal.String(),
		DefaultTerminalCommand: settings.DefaultTerminalCommand().String(),
		RepoRoots:              roots,
		WorkspaceRoot:          st.Locations.WorkspaceRoot.String(),
		Ready:                  st.Ready(),
	}, nil
}

// SaveSettings はターミナルのコマンドだけを保存する。置き場所は SaveLocations で保存する。
func (s *Service) SaveSettings(in SettingsView) error {
	cmd, err := settings.NewTerminalCommand(in.TerminalCommand)
	if err != nil {
		return err
	}
	return s.d.Settings.SaveTerminal(context.Background(), cmd)
}

// SaveLocations はリポジトリとワークスペースの置き場所を保存し、まだなら既存のワークスペースを取り込む。
func (s *Service) SaveLocations(in LocationsInput) error {
	ctx := context.Background()
	roots := make([]fspath.Abs, 0, len(in.RepoRoots))
	for _, raw := range in.RepoRoots {
		r, err := fspath.NewAbs(raw)
		if err != nil {
			return err
		}
		roots = append(roots, r)
	}
	var wsRoot fspath.Abs
	if in.WorkspaceRoot != "" {
		var err error
		if wsRoot, err = fspath.NewAbs(in.WorkspaceRoot); err != nil {
			return err
		}
	}
	l, err := settings.NewLocations(roots, wsRoot)
	if err != nil {
		return err
	}
	if err := s.d.Settings.SaveLocations(ctx, l); err != nil {
		return err
	}
	return s.d.Workspaces.ImportOnce(ctx)
}

// CheckLocation は置き場所の候補のフォルダがあるかと、その下のリポジトリの数を返す。無いフォルダはエラーにしない。
func (s *Service) CheckLocation(path string) (LocationView, error) {
	root, err := fspath.NewAbs(path)
	if err != nil {
		return LocationView{}, err
	}
	exists, n, err := s.d.CountRepos(context.Background(), root)
	if err != nil {
		return LocationView{}, err
	}
	return LocationView{Exists: exists, Repos: n}, nil
}

// SuggestedRepoRoot はリポジトリの置き場所の候補(ghq root)を返す。分からなければ空。
func (s *Service) SuggestedRepoRoot() string {
	return s.d.SuggestedRepoRoot.String()
}

// PickFolder はフォルダを選ぶダイアログを出し、選んだフォルダの絶対パスを返す。取り消したら空。
func (s *Service) PickFolder() (string, error) {
	return application.Get().Dialog.OpenFile().
		CanChooseDirectories(true).
		CanChooseFiles(false).
		CanCreateDirectories(true).
		PromptForSingleSelection()
}
