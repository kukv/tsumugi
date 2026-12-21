package orchestration

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// handoffText は昇格したオーケストレーターへの引き継ぎ。%[1]s はエージェント名、%[2]s は MembersText、%[3]s は timeline.Digest。
const handoffText = "このタスクは、ソロ（利用者とエージェント %[1]s の直接の会話）から、オーケストレーターのいるタスクになりました。" +
	"%[1]s はそのまま動いていて、あなたの配下に入ります。%[1]s への指示は `ws_msg` で送ってください（`ws_spawn` で作り直さない）。\n" +
	"\n" +
	"## 今のエージェント（ws_ls の結果）\n" +
	"%[2]s\n" +
	"\n" +
	"## これまでの利用者と %[1]s の会話（メッセージの本文だけ）\n" +
	"%[3]s\n" +
	"\n" +
	"利用者の指示を待ってください。"

// noticeText は昇格したときに今のエージェントへ届ける知らせ。
// --resume では新しい役割の指示が効かないので、ws_msg で報告することをこれで伝える。
const noticeText = "このタスクにオーケストレーターが付きました。これからの指示はオーケストレーターから届きます。" +
	"報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。今の作業は、そのまま続けてください。"

// Handoff は昇格したタスク t(エージェントは元のソロの 1 体)で、① 今のエージェントへの知らせ、
// ② オーケストレーターへの引き継ぎ(ここでオーケストレーターが起動する)、③ 最初の指示 firstMessage(空白だけなら送らない)の順に届ける。
//
// 昇格は取り消さないので、届けられなくても昇格したことは変わらない。
// ① の失敗はログだけにする。② が溜まっただけ(session.ErrQueued)なら、次に起動したとき、それまでに溜まっていた分に続けて、新しく送るメッセージより先に流れるので成功にする。
// (③ の Send は、記録したあとの失敗も ErrQueued で包まずに返すので、失敗は常にここへ来る。)
// それ以外で ② か ③ を届けられなかったら、オーケストレーターの会話で続けるよう伝える ErrConflict を返す
// (② が届かなければ ③ は送らず、利用者が書き直せるよう「引き継ぎと最初の指示」を渡せなかったと伝える。
// 要約の無いまま利用者の文だけが届くのを防ぐ)。
// 昇格したタスク(オーケストレーターがいて、エージェントは 1 体)でなければ、誰にも届けずに ErrConflict を返す。
func (s *Service) Handoff(ctx context.Context, t task.Task, firstMessage string) error {
	if !t.IsOrchestrated() || len(t.Agents) != 1 {
		return fmt.Errorf("%w: 昇格したばかりのタスク（オーケストレーターと、エージェント 1 体）ではないので、引き継げません", domain.ErrConflict)
	}
	a := t.Agents[0]
	hasFirst := strings.TrimSpace(firstMessage) != ""
	handoff := "引き継ぎ"
	if hasFirst {
		handoff = "引き継ぎと最初の指示"
	}
	// 一覧の状態は、知らせで変わる前のものを載せる
	ms := s.members(t)
	s.notify(ctx, a, ms[0].Status)

	evs, err := s.d.Timeline.List(ctx, a.ID)
	if err != nil {
		return handoffFailed(handoff, err)
	}
	text := fmt.Sprintf(handoffText, a.Name, MembersText(ms), timeline.Digest(evs, a.Name.String()))
	if err := delivered(s.d.Sessions.Deliver(ctx, t.Orchestrator.ID, s.message(timeline.FromApp, "", text))); err != nil {
		return handoffFailed(handoff, err)
	}
	if !hasFirst {
		return nil
	}
	if err := s.d.Sessions.Send(ctx, t.Orchestrator.ID, firstMessage); err != nil {
		return handoffFailed("最初の指示", err)
	}
	return nil
}

// notify は今のエージェント a に昇格を知らせる。停止中なら起こさずに溜め、そうでなければ流す
// (作業中ならそのターンの中で受け取られ、ターミナルで操作中なら溜めて「アプリに戻す」で流れる)。
// 届けられなくてもログに残すだけにする(オーケストレーターからの ws_msg には「［orchestrator より］」が付くので、相手は分かる)。
func (s *Service) notify(ctx context.Context, a agent.Agent, st agent.Status) {
	send := s.d.Sessions.Deliver
	if st.IsStopped() {
		send = s.d.Sessions.Enqueue
	}
	if err := delivered(send(ctx, a.ID, s.message(timeline.FromApp, "", noticeText))); err != nil {
		slog.Error("昇格したことをエージェントに知らせられません", "agent", a.ID.String(), "err", err)
	}
}

// delivered は、溜まっただけ(session.ErrQueued。次に起動したとき、溜まっていた分に続けて、新しく送るメッセージより先に流れる)を届いたものとみなし、それ以外のエラーを返す。
func delivered(err error) error {
	// 業務上の分岐: 溜めてあれば送り直す必要はない
	if errors.Is(err, session.ErrQueued) {
		return nil
	}
	return err
}

// HandoffError は、昇格のあとで What を渡せなかったこと。昇格は取り消さないので、オーケストレーターの会話で続けるよう伝える。
// Error はログ向けに原因までを含み、画面に出す文は UserMessage。errors.Is で ErrConflict と Cause のどちらにも一致する。
type HandoffError struct {
	What  string
	Cause error
}

func (e *HandoffError) Error() string {
	return fmt.Sprintf("%v: %s: %v", domain.ErrConflict, e.UserMessage(), e.Cause)
}

func (e *HandoffError) Unwrap() []error { return []error{domain.ErrConflict, e.Cause} }

// UserMessage は利用者に見せる文(原因は含めない)。
func (e *HandoffError) UserMessage() string {
	return fmt.Sprintf("オーケストレーターは付きましたが、%sを渡せませんでした。オーケストレーターの会話で、続きを指示してください", e.What)
}

// handoffFailed は、昇格のあとで what を渡せなかったことを HandoffError にする。
func handoffFailed(what string, err error) error {
	return &HandoffError{What: what, Cause: err}
}
