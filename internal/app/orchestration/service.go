// Package orchestration はオーケストレーターとエージェントのやり取り(ws_* の道具と、利用者が直接送ったことの知らせ)のユースケース。
package orchestration

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// Tasks はエージェント(オーケストレーターを含む)からタスクを引く。
type Tasks interface {
	FindByAgent(ctx context.Context, id agent.ID) (task.Task, error)
}

// Spawner はタスクにエージェントを 1 体増やし、まだブランチの無いエージェントのブランチを切る。実装は *task.Service。
type Spawner interface {
	// Spawn の ref はチェックアウトの名前かリポのフルパス。proposed はブランチ名で、渡していなければゼロ値。
	Spawn(ctx context.Context, id task.ID, ref string, proposed branch.Name) (agent.Agent, error)
	// CutBranch は caller の worktree にブランチを切り、切った名前を返す。
	CutBranch(ctx context.Context, id task.ID, caller agent.ID, proposed branch.Name) (branch.Name, error)
}

// Sessions はエージェントのプロセスに届ける。実装は *session.Manager。
// Deliver は、記録して溜めたがまだ流していないとき(起動か送信に失敗した、宛先がターミナルで操作中)だけ、
// session.ErrQueued を包んだエラーを返す。ターミナルで操作中のときは session.ErrQueuedInTerminal。
// Enqueue は記録して溜めるだけで、起動しない(次に起動したときに先に流れる)。
type Sessions interface {
	Deliver(ctx context.Context, id agent.ID, ev timeline.Event) error
	Enqueue(ctx context.Context, id agent.ID, ev timeline.Event) error
	Send(ctx context.Context, id agent.ID, text string) error
	Status(id agent.ID) agent.Status
}

// Timeline はエージェントの記録を読む(昇格の引き継ぎの要約に使う)。実装は infra/filestore(session.TimelineRepository と同じもの)。
type Timeline interface {
	// List は記録を古い順に返す。ファイルがなければ空。
	List(ctx context.Context, id agent.ID) ([]timeline.Event, error)
}

// Member は ws_ls に返す、エージェント 1 体とその状態。
type Member struct {
	Agent  agent.Agent
	Status agent.Status
}

// MembersText は ws_ls の結果と昇格の引き継ぎに載せる一覧の文。1 体 1 行で、エージェントがいなければそう書く。
func MembersText(ms []Member) string {
	if len(ms) == 0 {
		return "エージェントはいません"
	}
	lines := make([]string, 0, len(ms))
	for _, m := range ms {
		br := "ブランチなし"
		if !m.Agent.Branch.IsZero() {
			br = "ブランチ " + m.Agent.Branch.String()
		}
		lines = append(lines, fmt.Sprintf("%s: リポ %s、%s、状態 %s", m.Agent.Name, m.Agent.Repo, br, m.Status))
	}
	return strings.Join(lines, "\n")
}

type Deps struct {
	Tasks    Tasks
	Spawner  Spawner
	Sessions Sessions
	Timeline Timeline
	Now      func() time.Time
}

type Service struct {
	d Deps
}

func NewService(d Deps) *Service {
	return &Service{d: d}
}

// SpawnInput は ws_spawn の依頼。Repo はチェックアウトの名前かリポの本体の絶対パス。
type SpawnInput struct {
	Repo        string
	Branch      branch.Name // ゼロ値は「渡していない」
	Instruction string
}

// Spawn はオーケストレーター caller の依頼で in.Repo のリポにエージェントを増やし、最初の指示 in.Instruction を届ける。
// Spawner.Spawn は呼び出し元の goroutine で呼び、返ってから Deliver する(pump や Manager のロックの中で呼ぶと Close と止め合う)。
//
// エージェントを作ったあとで指示を届けられなかったときは、作ったことと、ws_spawn をやり直さないことを書いたエラーを返す
// (やり直すと同じリポに 2 体目ができる)。指示が溜まっていれば session.ErrQueued を包んだまま返す。
// 指示が空なら、何も作らずに ErrValidation を返す。
func (s *Service) Spawn(ctx context.Context, caller agent.ID, in SpawnInput) (agent.Agent, error) {
	if err := requireText(in.Instruction, "最初の指示が空です。エージェントに渡す指示を書いてください"); err != nil {
		return agent.Agent{}, err
	}
	t, err := s.d.Tasks.FindByAgent(ctx, caller)
	if err != nil {
		return agent.Agent{}, err
	}
	if err := t.RequireOrchestrator(caller); err != nil {
		return agent.Agent{}, err
	}
	a, err := s.d.Spawner.Spawn(ctx, t.ID, in.Repo, in.Branch)
	if err != nil {
		return agent.Agent{}, err
	}
	if err := s.d.Sessions.Deliver(ctx, a.ID, s.message(timeline.FromOrchestrator, "", in.Instruction)); err != nil {
		// 業務上の分岐: 溜めてあるかどうかで、オーケストレーターにしてほしいことが変わる
		if errors.Is(err, session.ErrQueued) {
			return agent.Agent{}, fmt.Errorf("エージェント %s を作りましたが、起動できませんでした。最初の指示は溜めてあり、次に起動したときに届きます。ws_spawn をやり直さないでください: %w", a.Name, err)
		}
		return agent.Agent{}, fmt.Errorf("エージェント %s を作りましたが、最初の指示を届けられませんでした。ws_spawn はやり直さず、ws_msg で指示を送ってください: %w", a.Name, err)
	}
	return a, nil
}

// Branch はエージェント caller の依頼で、担当の worktree にブランチ name を切り、切った名前を返す。
func (s *Service) Branch(ctx context.Context, caller agent.ID, name branch.Name) (branch.Name, error) {
	t, err := s.d.Tasks.FindByAgent(ctx, caller)
	if err != nil {
		return branch.Name{}, err
	}
	return s.d.Spawner.CutBranch(ctx, t.ID, caller, name)
}

// Message は caller から to にメッセージを届ける。宛先の決まりは Task.Recipient に任せる。本文が空なら ErrValidation。
// 記録して溜めたがまだ流していないとき(宛先を起動できなかった、ターミナルで操作中)は、session.ErrQueued を包んだエラーをそのまま返す。
// 受け付けた(次に起動したときに届く)ので、ws_msg はこれをツールのエラーにせず、送り直さないよう伝える。
func (s *Service) Message(ctx context.Context, caller agent.ID, to agent.Name, text string) error {
	if err := requireText(text, "本文が空です。送る文を書いてください"); err != nil {
		return err
	}
	t, err := s.d.Tasks.FindByAgent(ctx, caller)
	if err != nil {
		return err
	}
	rcpt, err := t.Recipient(caller, to)
	if err != nil {
		return err
	}
	sender, err := t.Agent(caller)
	if err != nil {
		return err
	}
	return s.d.Sessions.Deliver(ctx, rcpt.ID, s.message(sender.Name.String(), "", text))
}

// Members は caller と同じタスクのエージェント(オーケストレーターは含めない)と、それぞれの状態を返す。
func (s *Service) Members(ctx context.Context, caller agent.ID) ([]Member, error) {
	t, err := s.d.Tasks.FindByAgent(ctx, caller)
	if err != nil {
		return nil, err
	}
	return s.members(t), nil
}

// members は t のエージェント(オーケストレーターは含めない)と、それぞれの今の状態。
func (s *Service) members(t task.Task) []Member {
	ms := make([]Member, 0, len(t.Agents))
	for _, a := range t.Agents {
		ms = append(ms, Member{Agent: a, Status: s.d.Sessions.Status(a.ID)})
	}
	return ms
}

// SendFromUser は利用者が画面から id に書いたメッセージを送り、オーケストレーターのいるタスクのエージェントなら、
// 書いたことをオーケストレーターにも知らせる。
// Send が通ったあとは、知らせが溜まっただけ(session.ErrQueued)でも記録の前に失敗しても、ログに残して成功にする。
// 知らせは通知にすぎず、エージェントには届いているので、エラーを返すと利用者が送り直し、エージェントに二重に届くため。
func (s *Service) SendFromUser(ctx context.Context, id agent.ID, text string) error {
	t, err := s.d.Tasks.FindByAgent(ctx, id)
	if err != nil {
		return err
	}
	a, err := t.Agent(id)
	if err != nil {
		return err
	}
	if err := s.d.Sessions.Send(ctx, id, text); err != nil {
		return err
	}
	o, ok := t.UserCopyTo(id)
	if !ok {
		return nil
	}
	if err := s.d.Sessions.Deliver(ctx, o.ID, s.message("", a.Name.String(), text)); err != nil {
		// 業務上の分岐: ターミナルで操作中なので溜めただけ。アプリに戻したときに届くので、失敗ではない
		if errors.Is(err, session.ErrQueuedInTerminal) {
			return nil
		}
		slog.Error("オーケストレーターに利用者の発言を知らせられません", "agent", id.String(), "orchestrator", o.ID.String(), "err", err)
	}
	return nil
}

// message は利用者の側(user)のメッセージの記録を、今の時刻で作る。from は送り手、to は利用者が書いた宛先。
func (s *Service) message(from, to, text string) timeline.Event {
	return timeline.Event{Kind: timeline.KindMessage, Role: timeline.RoleUser, From: from, To: to, Text: text, At: s.d.Now()}
}

// requireText は本文が空白だけでないことを確かめる。空なら msg を理由にした ErrValidation を返す
// (空のまま届けると、宛先には「［X より］」だけが流れる)。
func requireText(text, msg string) error {
	if strings.TrimSpace(text) == "" {
		return fmt.Errorf("%w: %s", domain.ErrValidation, msg)
	}
	return nil
}
