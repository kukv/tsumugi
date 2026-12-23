package session_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// lose は claude と同じく、再開するセッションが無いことを知らせて終わる。
func (e *env) lose() {
	p := e.cli.Last()
	p.Emit(timeline.Event{Kind: timeline.KindSessionLost, At: now})
	p.Emit(timeline.Event{Kind: timeline.KindError, At: now, Text: "claude が終了しました（コード 1）"})
	p.Close()
}

func (e *env) waitStarts(t *testing.T, n int) {
	t.Helper()
	waitFor(t, "starts", func() bool { return len(e.cli.Starts()) == n })
}

func (e *env) saved(t *testing.T) agent.Agent {
	t.Helper()
	tk := must(e.store.FindByAgent(context.Background(), e.id))
	return must(tk.Agent(e.id))
}

// セッションの記録が消えていたら、新しいセッションを始め、要約のあとに、読まれなかったメッセージを順に送り直す。
func TestLostSessionRestartsWithRecap(t *testing.T) {
	e := newEnv(t, "gone")
	old := timeline.Event{Kind: timeline.KindMessage, At: now.Add(-time.Hour), Role: timeline.RoleUser, Text: "昔の依頼"}
	if err := e.tl.Append(context.Background(), e.id, old); err != nil {
		t.Fatal(err)
	}
	e.deliver(t, fromEvent("orchestrator", "指示A"))
	e.send(t, "依頼B")
	e.lose()
	e.waitStarts(t, 2)
	waitFor(t, "resent", func() bool { return len(e.cli.Last().Sent()) == 3 })

	if r := e.cli.Starts()[1].Resume; !r.IsZero() {
		t.Fatalf("resume = %s", r)
	}
	sent := e.cli.Last().Sent()
	if !strings.HasPrefix(sent[0], "［tsumugi アプリより］") || !strings.Contains(sent[0], "昔の依頼") ||
		strings.Contains(sent[0], "指示A") || strings.Contains(sent[0], "依頼B") {
		t.Fatalf("recap = %q", sent[0])
	}
	if !slices.Equal(sent[1:], []string{"［orchestrator より］指示A", "依頼B"}) {
		t.Fatalf("sent = %v", sent)
	}
	waitFor(t, "queue flushed", func() bool { return len(e.queued(t)) == 0 })
	// 会話に残るのは知らせ 1 件だけ。エラーも、メッセージの 2 つ目も出さない
	var texts []string
	for _, ev := range e.events(t) {
		texts = append(texts, ev.Text)
	}
	if want := []string{"昔の依頼", "指示A", "依頼B", timeline.SessionRestarted}; !slices.Equal(texts, want) {
		t.Fatalf("saved = %v", texts)
	}
}

// CLI が始まったあとに読まれたメッセージは、あとで終わっても送り直さない。
func TestExitAfterSessionStartedDoesNotResend(t *testing.T) {
	e := newEnv(t, "s1")
	e.send(t, "hello")
	p := e.cli.Last()
	p.Emit(timeline.Event{Kind: timeline.KindSession, At: now, SessionID: "s1"})
	p.Close()
	e.waitStatus(t, agent.StatusStopped)
	e.send(t, "again")
	if got := e.cli.Last().Sent(); !slices.Equal(got, []string{"again"}) {
		t.Fatalf("sent = %v", got)
	}
}

// アプリを閉じている途中なら起こさず、溜めておく。
func TestLostSessionWhileShuttingDownKeepsQueue(t *testing.T) {
	e := newEnv(t, "gone")
	e.send(t, "hello")
	e.cli.Last().Emit(timeline.Event{Kind: timeline.KindSessionLost, At: now})
	e.m.StopAll()
	waitFor(t, "queued", func() bool { return len(e.queued(t)) == 2 })
	time.Sleep(20 * time.Millisecond)
	if n := len(e.cli.Starts()); n != 1 {
		t.Fatalf("starts = %d", n)
	}
	if _, ok := e.saved(t).Session(); ok {
		t.Fatal("消えたセッションの ID が残っている")
	}
}

// ターミナルで開く途中で消えていると分かったら、開かずに、溜めた分を新しいセッションで流す。
func TestOpenInTerminalFindsLostSession(t *testing.T) {
	e := newEnv(t, "gone")
	e.send(t, "hello")
	e.cli.Last().Emit(timeline.Event{Kind: timeline.KindSessionLost, At: now})
	if err := e.m.OpenInTerminal(context.Background(), e.id); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if n := len(e.term.Opens()); n != 0 {
		t.Fatalf("opens = %d", n)
	}
	e.waitStarts(t, 2)
	waitFor(t, "resent", func() bool { return len(e.cli.Last().Sent()) == 2 })
}

// 起動できなかったメッセージは会話に残さない(入力欄に残るので、送り直すと 2 つ並ぶ)。
func TestSendDoesNotRecordWhenStartFails(t *testing.T) {
	e := newEnv(t, "s1")
	boom := errors.New("no claude")
	e.cli.FailStart(boom)
	if err := e.m.Send(context.Background(), e.id, "hello"); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	if evs := e.events(t); len(evs) != 0 {
		t.Fatalf("saved = %+v", evs)
	}
	e.cli.FailStart(nil)
	e.send(t, "hello")
	if evs := e.events(t); len(evs) != 1 {
		t.Fatalf("saved = %+v", evs)
	}
}

// ターミナルで開いたままアプリを起動し直しても、ターミナルで操作中のまま。戻したら忘れる。
func TestTerminalSurvivesRestart(t *testing.T) {
	e := newEnv(t, "s1")
	if err := e.m.OpenInTerminal(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	r := newEnvWith(t, must(e.store.FindByAgent(context.Background(), e.id)))
	r.m.Restore([]task.Task{must(r.store.FindByAgent(context.Background(), r.id))})
	if st := r.m.Status(r.id); !st.IsTerminal() {
		t.Fatalf("status = %s", st)
	}
	if err := r.m.Send(context.Background(), r.id, "x"); !errors.Is(err, session.ErrInTerminal) {
		t.Fatalf("err = %v", err)
	}
	if err := r.m.ReturnFromTerminal(context.Background(), r.id); err != nil {
		t.Fatal(err)
	}
	if r.saved(t).InTerminal || !r.m.Status(r.id).IsStopped() {
		t.Fatalf("saved = %v, status = %s", r.saved(t).InTerminal, r.m.Status(r.id))
	}
}

func TestOpenInTerminalFailureIsForgotten(t *testing.T) {
	e := newEnv(t, "s1")
	e.term.Err = errors.New("boom")
	if err := e.m.OpenInTerminal(context.Background(), e.id); err == nil {
		t.Fatal("want error")
	}
	if e.saved(t).InTerminal {
		t.Fatal("開けなかったのに、ターミナルで操作中として残っている")
	}
}
