package orchestration_test

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/kukv/tsumugi/internal/app/orchestration"
	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// noticeWant は、昇格したときに今のエージェントへ届く知らせの本文。
const noticeWant = "このタスクにオーケストレーターが付きました。これからの指示はオーケストレーターから届きます。" +
	"報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。今の作業は、そのまま続けてください。"

// promotedTask はソロの structure のタスクを昇格したあとの形(オーケストレーターと、元のエージェント 1 体)。
func promotedTask() task.Task {
	tk := teamTask()
	tk.Agents = []agent.Agent{newAgent("structure")}
	return tk
}

// soloTalk はソロのあいだの structure の記録。要約には利用者とエージェントの発言だけが入る。
func soloTalk() []timeline.Event {
	return []timeline.Event{
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, Text: "直して", At: now},
		{Kind: timeline.KindToolUse, ToolUseID: "tu1", ToolName: "Bash", At: now},
		{Kind: timeline.KindMessage, Role: timeline.RoleAssistant, Text: "直しました", At: now},
	}
}

func TestHandoffOrder(t *testing.T) {
	tk := promotedTask()
	st := tk.Agents[0]
	e := newEnv(tk)
	e.sessions.Statuses = map[agent.ID]agent.Status{st.ID: agent.StatusWorking}
	e.timeline.Events = map[agent.ID][]timeline.Event{st.ID: soloTalk()}

	if err := e.svc.Handoff(context.Background(), tk, "続けて"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Deliver", "Deliver", "Send"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}
	calls := e.log.Calls()
	// ① 今のエージェントへの知らせ
	if d := calls[0]; d.Agent != st.ID || !reflect.DeepEqual(d.Event, message(timeline.FromApp, "", noticeWant)) {
		t.Fatalf("知らせ = %+v", d)
	}
	// ② オーケストレーターへの引き継ぎ(ws_ls の文と、ソロの会話の要約)
	handoff := "このタスクは、ソロ（利用者とエージェント structure の直接の会話）から、オーケストレーターのいるタスクになりました。" +
		"structure はそのまま動いていて、あなたの配下に入ります。structure への指示は `ws_msg` で送ってください（`ws_spawn` で作り直さない）。\n" +
		"\n" +
		"## 今のエージェント（ws_ls の結果）\n" +
		"structure: リポ github.com/kukv/structure、ブランチ fix-login、状態 working\n" +
		"\n" +
		"## これまでの利用者と structure の会話（メッセージの本文だけ）\n" +
		"【利用者】\n直して\n\n【structure】\n直しました\n" +
		"\n" +
		"利用者の指示を待ってください。"
	if d := calls[1]; d.Agent != tk.Orchestrator.ID || !reflect.DeepEqual(d.Event, message(timeline.FromApp, "", handoff)) {
		t.Fatalf("引き継ぎ = %+v\nwant text %q", d, handoff)
	}
	// ③ 利用者の最初の指示
	if s := calls[2]; s.Agent != tk.Orchestrator.ID || s.Text != "続けて" {
		t.Fatalf("Send = %+v", s)
	}
}

func TestHandoffNoticeByStatus(t *testing.T) {
	tk := promotedTask()
	st := tk.Agents[0]

	// 停止中: 起こさずに溜める(次に起動したとき先に流れる)
	e := newEnv(tk)
	if err := e.svc.Handoff(context.Background(), tk, "続けて"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Enqueue", "Deliver", "Send"}) {
		t.Fatalf("停止中: calls = %v", e.log.Methods())
	}
	calls := e.log.Calls()
	if c := calls[0]; c.Agent != st.ID || !reflect.DeepEqual(c.Event, message(timeline.FromApp, "", noticeWant)) {
		t.Fatalf("停止中: 知らせ = %+v", c)
	}
	if !strings.Contains(calls[1].Event.Text, "structure: リポ github.com/kukv/structure、ブランチ fix-login、状態 stopped") {
		t.Fatalf("停止中: 引き継ぎ = %q", calls[1].Event.Text)
	}

	// 停止中でなければ流す
	for _, status := range []agent.Status{agent.StatusStarting, agent.StatusIdle, agent.StatusWorking, agent.StatusWaiting, agent.StatusTerminal} {
		e := newEnv(tk)
		e.sessions.Statuses = map[agent.ID]agent.Status{st.ID: status}
		if err := e.svc.Handoff(context.Background(), tk, "続けて"); err != nil {
			t.Fatalf("%s: %v", status, err)
		}
		if !slices.Equal(e.log.Methods(), []string{"Deliver", "Deliver", "Send"}) {
			t.Fatalf("%s: calls = %v", status, e.log.Methods())
		}
		if c := e.log.Calls()[0]; c.Agent != st.ID {
			t.Fatalf("%s: 知らせ = %+v", status, c)
		}
	}

	// ターミナルで操作中: 溜めただけ(ErrQueuedInTerminal)でも、「アプリに戻す」で流れるので成功
	e = newEnv(tk)
	e.sessions.Statuses = map[agent.ID]agent.Status{st.ID: agent.StatusTerminal}
	e.sessions.DeliverErrs = map[agent.ID]error{st.ID: session.ErrQueuedInTerminal}
	if err := e.svc.Handoff(context.Background(), tk, "続けて"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Deliver", "Deliver", "Send"}) {
		t.Fatalf("ターミナル: calls = %v", e.log.Methods())
	}

	// 最初の指示が空なら送らない
	for _, first := range []string{"", " \n\t　"} {
		e := newEnv(tk)
		if err := e.svc.Handoff(context.Background(), tk, first); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(e.log.Methods(), []string{"Enqueue", "Deliver"}) {
			t.Fatalf("%q: calls = %v", first, e.log.Methods())
		}
	}
}

// 昇格は取り消せないので、届けられなくても昇格したことは変わらない。
// 知らせの失敗はログだけ、溜まっただけなら成功、それ以外はオーケストレーターの会話で続けるよう伝える ErrConflict。
func TestHandoffFailureAfterPromotion(t *testing.T) {
	tk := promotedTask()
	st := tk.Agents[0]
	o := tk.Orchestrator.ID
	boom := errors.New("書けません")

	// 知らせの失敗は、ログだけで続ける(Deliver でも Enqueue でも)
	e := newEnv(tk)
	e.sessions.Statuses = map[agent.ID]agent.Status{st.ID: agent.StatusIdle}
	e.sessions.DeliverErrs = map[agent.ID]error{st.ID: boom}
	if err := e.svc.Handoff(context.Background(), tk, "続けて"); err != nil {
		t.Fatalf("知らせの Deliver の失敗: err = %v", err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Deliver", "Deliver", "Send"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}
	e = newEnv(tk)
	e.sessions.EnqueueErr = boom
	if err := e.svc.Handoff(context.Background(), tk, "続けて"); err != nil {
		t.Fatalf("知らせの Enqueue の失敗: err = %v", err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Enqueue", "Deliver", "Send"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}

	// 引き継ぎや最初の指示が溜まっただけなら成功(次に起動したとき先に流れる)
	e = newEnv(tk)
	e.sessions.DeliverErrs = map[agent.ID]error{o: queued()}
	if err := e.svc.Handoff(context.Background(), tk, "続けて"); err != nil {
		t.Fatalf("引き継ぎが溜まっただけ: err = %v", err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Enqueue", "Deliver", "Send"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}
	e = newEnv(tk)
	e.sessions.SendErr = queued()
	if err := e.svc.Handoff(context.Background(), tk, "続けて"); err != nil {
		t.Fatalf("最初の指示が溜まっただけ: err = %v", err)
	}
	if !slices.Equal(e.log.Methods(), []string{"Enqueue", "Deliver", "Send"}) {
		t.Fatalf("calls = %v", e.log.Methods())
	}

	for _, c := range []struct {
		name  string
		setup func(e *env)
		first string
		what  string
		calls []string
	}{
		{
			// 引き継ぎが届かなかったので、最初の指示も送らない(要約の無いまま利用者の文だけが届くのを防ぐ)。
			// 利用者が書き直せるよう、最初の指示も渡せなかったと伝える
			name:  "引き継ぎの Deliver が記録の前に失敗",
			setup: func(e *env) { e.sessions.DeliverErrs = map[agent.ID]error{o: boom} },
			first: "続けて",
			what:  "引き継ぎと最初の指示",
			calls: []string{"Enqueue", "Deliver"},
		},
		{
			name:  "引き継ぎの Deliver が記録の前に失敗(最初の指示なし)",
			setup: func(e *env) { e.sessions.DeliverErrs = map[agent.ID]error{o: boom} },
			first: "",
			what:  "引き継ぎ",
			calls: []string{"Enqueue", "Deliver"},
		},
		{
			name:  "要約に使う記録を読めない",
			setup: func(e *env) { e.timeline.Err = boom },
			first: "続けて",
			what:  "引き継ぎと最初の指示",
			calls: []string{"Enqueue"},
		},
		{
			name:  "要約に使う記録を読めない(最初の指示なし)",
			setup: func(e *env) { e.timeline.Err = boom },
			first: " \n",
			what:  "引き継ぎ",
			calls: []string{"Enqueue"},
		},
		{
			name:  "最初の指示の Send が失敗",
			setup: func(e *env) { e.sessions.SendErr = boom },
			first: "続けて",
			what:  "最初の指示",
			calls: []string{"Enqueue", "Deliver", "Send"},
		},
	} {
		e := newEnv(tk)
		c.setup(e)
		err := e.svc.Handoff(context.Background(), tk, c.first)
		if !errors.Is(err, domain.ErrConflict) || !errors.Is(err, boom) {
			t.Fatalf("%s: err = %v, want ErrConflict", c.name, err)
		}
		var he *orchestration.HandoffError
		if !errors.As(err, &he) || he.What != c.what {
			t.Fatalf("%s: err = %v, want HandoffError{What: %q}", c.name, err, c.what)
		}
		if want := "オーケストレーターは付きましたが、" + c.what + "を渡せませんでした。オーケストレーターの会話で、続きを指示してください"; he.UserMessage() != want || strings.Contains(he.UserMessage(), boom.Error()) {
			t.Fatalf("%s: UserMessage = %q, want %q", c.name, he.UserMessage(), want)
		}
		for _, want := range []string{fmt.Sprintf("オーケストレーターは付きましたが、%sを渡せませんでした", c.what), "オーケストレーターの会話で、続きを指示してください"} {
			if !strings.Contains(err.Error(), want) {
				t.Errorf("%s: err = %q, want %q", c.name, err, want)
			}
		}
		if !slices.Equal(e.log.Methods(), c.calls) {
			t.Fatalf("%s: calls = %v, want %v", c.name, e.log.Methods(), c.calls)
		}
	}
}

// errorLogs は slog の Error 以上の記録を数える。
type errorLogs struct{ n atomic.Int32 }

func (h *errorLogs) Enabled(_ context.Context, l slog.Level) bool { return l >= slog.LevelError }
func (h *errorLogs) Handle(context.Context, slog.Record) error    { h.n.Add(1); return nil }
func (h *errorLogs) WithAttrs([]slog.Attr) slog.Handler           { return h }
func (h *errorLogs) WithGroup(string) slog.Handler                { return h }

// captureErrorLogs はテストのあいだ slog の既定を差し替え、Error の記録を数える。終わったら戻す。
func captureErrorLogs(t *testing.T) *errorLogs {
	t.Helper()
	prev := slog.Default()
	h := &errorLogs{}
	slog.SetDefault(slog.New(h))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return h
}

// 知らせが溜まっただけ(ErrQueued / ErrQueuedInTerminal)は届いたものとみなしてログに残さず、本当の失敗だけを 1 回ログに残す。
func TestHandoffNoticeLogsOnlyRealFailures(t *testing.T) {
	tk := promotedTask()
	st := tk.Agents[0]
	boom := errors.New("boom")
	for _, c := range []struct {
		name    string
		status  agent.Status
		deliver error
		enqueue error
		want    int32
	}{
		{name: "Deliver が届いた", status: agent.StatusIdle, want: 0},
		{name: "Deliver が溜まっただけ", status: agent.StatusIdle, deliver: queued(), want: 0},
		{name: "ターミナルで操作中で溜めただけ", status: agent.StatusTerminal, deliver: session.ErrQueuedInTerminal, want: 0},
		{name: "Deliver が失敗", status: agent.StatusIdle, deliver: boom, want: 1},
		{name: "Enqueue が溜めた", status: agent.StatusStopped, want: 0},
		{name: "Enqueue が失敗", status: agent.StatusStopped, enqueue: boom, want: 1},
	} {
		logs := captureErrorLogs(t)
		e := newEnv(tk)
		e.sessions.Statuses = map[agent.ID]agent.Status{st.ID: c.status}
		e.sessions.DeliverErrs = map[agent.ID]error{st.ID: c.deliver}
		e.sessions.EnqueueErr = c.enqueue
		if err := e.svc.Handoff(context.Background(), tk, "続けて"); err != nil {
			t.Fatalf("%s: err = %v", c.name, err)
		}
		if got := logs.n.Load(); got != c.want {
			t.Errorf("%s: エラーのログ = %d 件, want %d", c.name, got, c.want)
		}
	}
}

// 昇格したタスク(オーケストレーターがいて、エージェントは 1 体)でなければ、誰にも何も届けずに断る。
func TestHandoffRejectsNonPromotedTask(t *testing.T) {
	empty := promotedTask()
	empty.Agents = []agent.Agent{}
	for name, tk := range map[string]task.Task{
		"ソロ":          soloTask(),
		"エージェントが 2 体": teamTask(),
		"エージェントがいない":  empty,
	} {
		e := newEnv(tk)
		if err := e.svc.Handoff(context.Background(), tk, "続けて"); !errors.Is(err, domain.ErrConflict) {
			t.Fatalf("%s: err = %v, want ErrConflict", name, err)
		}
		if calls := e.log.Calls(); len(calls) != 0 {
			t.Fatalf("%s: calls = %+v", name, calls)
		}
	}
}
