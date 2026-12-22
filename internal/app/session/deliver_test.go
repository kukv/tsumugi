package session_test

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"

	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/app/session/sessiontest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// fromEvent は from から届いたメッセージの記録を作る。
func fromEvent(from, text string) timeline.Event {
	return timeline.Event{Kind: timeline.KindMessage, At: now, Role: timeline.RoleUser, From: from, Text: text}
}

// deliver は ev を届ける。ターミナルで操作中で溜めただけ(ErrQueuedInTerminal)も、受け付けたので成功とみなす。
func (e *env) deliver(t *testing.T, ev timeline.Event) {
	t.Helper()
	if err := e.m.Deliver(context.Background(), e.id, ev); err != nil && !errors.Is(err, session.ErrQueuedInTerminal) {
		t.Fatal(err)
	}
}

func (e *env) queued(t *testing.T) []timeline.Event {
	t.Helper()
	evs, err := e.box.List(context.Background(), e.id)
	if err != nil {
		t.Fatal(err)
	}
	return evs
}

func TestDeliverStartsStoppedAgent(t *testing.T) {
	e := newEnv(t, "s1")
	e.deliver(t, fromEvent("orchestrator", "本文"))

	starts := e.cli.Starts()
	if len(starts) != 1 || starts[0].Resume.String() != "s1" {
		t.Fatalf("starts = %+v", starts)
	}
	if got := e.cli.Last().Sent(); !slices.Equal(got, []string{"［orchestrator より］本文"}) {
		t.Fatalf("sent = %v", got)
	}
	evs := e.events(t)
	if len(evs) != 1 || evs[0].From != "orchestrator" || evs[0].Text != "本文" || !evs[0].Role.IsUser() {
		t.Fatalf("saved = %+v", evs)
	}
	if q := e.queued(t); len(q) != 0 {
		t.Fatalf("queued = %+v", q)
	}
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("status = %s", st)
	}
}

func TestDeliverQueuesWhileInTerminal(t *testing.T) {
	e := newEnv(t, "s1")
	if err := e.m.OpenInTerminal(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	// 溜めただけなので、送り手に溜めたことを伝える(受け付けてあるので、ErrQueued としても見える)
	for _, text := range []string{"一つ目", "二つ目"} {
		err := e.m.Deliver(context.Background(), e.id, fromEvent("orchestrator", text))
		if !errors.Is(err, session.ErrQueuedInTerminal) || !errors.Is(err, session.ErrQueued) {
			t.Fatalf("%s: err = %v", text, err)
		}
	}

	if n := len(e.cli.Starts()); n != 0 {
		t.Fatalf("starts = %d", n)
	}
	if q := e.queued(t); len(q) != 2 || q[0].Text != "一つ目" || q[1].Text != "二つ目" {
		t.Fatalf("queued = %+v", q)
	}
	if evs := e.events(t); len(evs) != 2 {
		t.Fatalf("saved = %+v", evs)
	}
	if st := e.m.Status(e.id); !st.IsTerminal() {
		t.Fatalf("status = %s", st)
	}

	if err := e.m.ReturnFromTerminal(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	starts := e.cli.Starts()
	if len(starts) != 1 || starts[0].Resume.String() != "s1" {
		t.Fatalf("starts = %+v", starts)
	}
	want := []string{"［orchestrator より］一つ目", "［orchestrator より］二つ目"}
	if got := e.cli.Last().Sent(); !slices.Equal(got, want) {
		t.Fatalf("sent = %v", got)
	}
	if q := e.queued(t); len(q) != 0 {
		t.Fatalf("queued = %+v", q)
	}
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("status = %s", st)
	}
}

func TestSendFlushesQueuedFirst(t *testing.T) {
	e := newEnv(t, "s1")
	// アプリを閉じる前に溜まっていた分(時系列には届いたときに記録済み)
	if err := e.box.Push(context.Background(), e.id, fromEvent("orchestrator", "溜まっていた")); err != nil {
		t.Fatal(err)
	}
	e.send(t, "hello")

	want := []string{"［orchestrator より］溜まっていた", "hello"}
	if got := e.cli.Last().Sent(); !slices.Equal(got, want) {
		t.Fatalf("sent = %v", got)
	}
	if q := e.queued(t); len(q) != 0 {
		t.Fatalf("queued = %+v", q)
	}
	if evs := e.events(t); len(evs) != 1 || evs[0].Text != "hello" {
		t.Fatalf("saved = %+v", evs)
	}
}

func TestDeliverKeepsQueueWhenSendFails(t *testing.T) {
	e := newEnv(t, "s1")
	e.send(t, "hello")
	p := e.cli.Last()
	boom := errors.New("broken pipe")
	p.FailSend(0, boom)

	if err := e.m.Deliver(context.Background(), e.id, fromEvent("orchestrator", "届かない")); !errors.Is(err, boom) || !errors.Is(err, session.ErrQueued) {
		t.Fatalf("err = %v", err)
	}
	if q := e.queued(t); len(q) != 1 || q[0].Text != "届かない" {
		t.Fatalf("queued = %+v", q)
	}

	// 送れるようになったら、次に送るときに先に流れる
	p.FailSend(0, nil)
	e.send(t, "again")
	want := []string{"hello", "［orchestrator より］届かない", "again"}
	if got := p.Sent(); !slices.Equal(got, want) {
		t.Fatalf("sent = %v", got)
	}
	if q := e.queued(t); len(q) != 0 {
		t.Fatalf("queued = %+v", q)
	}
}

func TestFlushStopsAtFailure(t *testing.T) {
	e := newEnv(t, "s1")
	e.send(t, "hello")
	p := e.cli.Last()
	for _, text := range []string{"一つ目", "二つ目", "三つ目"} {
		if err := e.box.Push(context.Background(), e.id, fromEvent("orchestrator", text)); err != nil {
			t.Fatal(err)
		}
	}
	boom := errors.New("broken pipe")
	p.FailSend(1, boom)

	if err := e.m.Send(context.Background(), e.id, "next"); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	if got := p.Sent(); !slices.Equal(got, []string{"hello", "［orchestrator より］一つ目"}) {
		t.Fatalf("sent = %v", got)
	}
	// 送れた 1 件だけ外し、送れなかった分から後ろは溜めたまま
	if q := e.queued(t); len(q) != 2 || q[0].Text != "二つ目" || q[1].Text != "三つ目" {
		t.Fatalf("queued = %+v", q)
	}
}

func TestDeliverWhileWaitingKeepsWaiting(t *testing.T) {
	e := newEnv(t, "s1")
	e.send(t, "push")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	e.waitStatus(t, agent.StatusWaiting)

	e.deliver(t, fromEvent("orchestrator", "途中の指示"))
	if got := p.Sent(); !slices.Equal(got, []string{"push", "［orchestrator より］途中の指示"}) {
		t.Fatalf("sent = %v", got)
	}
	// 許可確認はまだ待っているので、返事待ちのまま
	if st := e.m.Status(e.id); !st.IsWaiting() {
		t.Fatalf("status = %s", st)
	}

	if err := e.m.RespondPermission(context.Background(), e.id, "r1", true); err != nil {
		t.Fatal(err)
	}
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("status = %s", st)
	}
}

func TestRetiredRefusesOpenInTerminal(t *testing.T) {
	e := newEnv(t, "s1")
	if err := e.m.Retire(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	if err := e.m.OpenInTerminal(context.Background(), e.id); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if opens := e.term.Opens(); len(opens) != 0 {
		t.Fatalf("opens = %+v", opens)
	}
	if st := e.m.Status(e.id); !st.IsStopped() {
		t.Fatalf("status = %s", st)
	}
}

func TestRetiredRefusesDeliver(t *testing.T) {
	e := newEnv(t, "s1")
	e.send(t, "hello")
	p := e.cli.Last()

	if err := e.m.Retire(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	if n := p.Stops(); n != 1 {
		t.Fatalf("stops = %d", n)
	}
	if st := e.m.Status(e.id); !st.IsStopped() {
		t.Fatalf("status = %s", st)
	}
	if err := e.m.Deliver(context.Background(), e.id, fromEvent("orchestrator", "閉じる途中")); !errors.Is(err, domain.ErrConflict) || errors.Is(err, session.ErrQueued) {
		t.Fatalf("deliver: err = %v", err)
	}
	if err := e.m.Send(context.Background(), e.id, "閉じる途中"); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("send: err = %v", err)
	}
	if n := len(e.cli.Starts()); n != 1 {
		t.Fatalf("starts = %d", n)
	}
	// 断ったものは記録も溜め置きもしない
	if evs := e.events(t); len(evs) != 1 {
		t.Fatalf("saved = %+v", evs)
	}
	if q := e.queued(t); len(q) != 0 {
		t.Fatalf("queued = %+v", q)
	}

	e.m.Reinstate(e.id)
	e.deliver(t, fromEvent("orchestrator", "戻った"))
	if n := len(e.cli.Starts()); n != 2 {
		t.Fatalf("starts = %d", n)
	}
	if got := e.cli.Last().Sent(); !slices.Equal(got, []string{"［orchestrator より］戻った"}) {
		t.Fatalf("sent = %v", got)
	}
}

func TestReturnFromTerminalKeepsRetiredStopped(t *testing.T) {
	e := newEnv(t, "s1")
	if err := e.m.OpenInTerminal(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	e.deliver(t, fromEvent("orchestrator", "溜まった"))
	if err := e.m.Retire(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}

	if err := e.m.ReturnFromTerminal(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	if n := len(e.cli.Starts()); n != 0 {
		t.Fatalf("starts = %d", n)
	}
	if st := e.m.Status(e.id); !st.IsStopped() {
		t.Fatalf("status = %s", st)
	}
	if q := e.queued(t); len(q) != 1 {
		t.Fatalf("queued = %+v", q)
	}
}

func TestConcurrentSessionsKeepBoth(t *testing.T) {
	tk := newTask("tsumugi", "")
	other := newTask("relaydesk", "").Agents[0]
	tk.Agents = append(tk.Agents, other)
	e := newEnvWith(t, tk)

	ids := []agent.ID{e.id, other.ID}
	sids := []string{"s-a", "s-b"}
	procs := make([]*sessiontest.Process, len(ids))
	for i, id := range ids {
		if err := e.m.Send(context.Background(), id, "hello"); err != nil {
			t.Fatal(err)
		}
		procs[i] = e.cli.Last()
	}

	var wg sync.WaitGroup
	for i := range ids {
		wg.Go(func() { procs[i].Emit(timeline.Event{Kind: timeline.KindSession, At: now, SessionID: sids[i]}) })
	}
	wg.Wait()

	waitFor(t, "both sessions saved", func() bool {
		saved, err := e.store.FindByAgent(context.Background(), e.id)
		if err != nil {
			t.Fatal(err)
		}
		for i, id := range ids {
			a, err := saved.Agent(id)
			if err != nil {
				t.Fatal(err)
			}
			if sid, ok := a.Session(); !ok || sid.String() != sids[i] {
				return false
			}
		}
		return true
	})
}

// 中断すると、CLI は確認を取り下げてからターンを終える。待ちは残らないので、次に送ったら作業中になる。
func TestSendAfterInterruptedPermissionGoesWorking(t *testing.T) {
	e := newEnv(t, "s1")
	e.send(t, "push")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	e.waitStatus(t, agent.StatusWaiting)
	p.Emit(cancelEvent("r1"))
	p.Emit(timeline.Event{Kind: timeline.KindTurnEnd, At: now})
	e.waitStatus(t, agent.StatusIdle)

	e.send(t, "続けて")
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("status = %s", st)
	}
}

// 停止中のエージェントには、起こさずに記録して溜める。溜めた分は次に起動したときに先に流れる。
// 閉じている途中なら、記録も溜め置きもせずに断る。
func TestEnqueueDoesNotStart(t *testing.T) {
	e := newEnv(t, "s1")
	if err := e.m.Enqueue(context.Background(), e.id, fromEvent(timeline.FromApp, "知らせ")); err != nil {
		t.Fatal(err)
	}
	if n := len(e.cli.Starts()); n != 0 {
		t.Fatalf("starts = %d", n)
	}
	if st := e.m.Status(e.id); !st.IsStopped() {
		t.Fatalf("status = %s", st)
	}
	if evs := e.events(t); len(evs) != 1 || evs[0].From != timeline.FromApp || evs[0].Text != "知らせ" {
		t.Fatalf("saved = %+v", evs)
	}
	if q := e.queued(t); len(q) != 1 || q[0].Text != "知らせ" {
		t.Fatalf("queued = %+v", q)
	}
	// 保存した記録は画面に知らせる(状態は変えないので、状態の発行は無い)
	if got := describe(e.rec.Events()); !slices.Equal(got, []string{"event:message"}) {
		t.Fatalf("published = %v", got)
	}

	e.send(t, "hello")
	if got := e.cli.Last().Sent(); !slices.Equal(got, []string{"［tsumugi アプリより］知らせ", "hello"}) {
		t.Fatalf("sent = %v", got)
	}
	if q := e.queued(t); len(q) != 0 {
		t.Fatalf("queued = %+v", q)
	}

	// 閉じている途中
	r := newEnv(t, "s1")
	if err := r.m.Retire(context.Background(), r.id); err != nil {
		t.Fatal(err)
	}
	if err := r.m.Enqueue(context.Background(), r.id, fromEvent(timeline.FromApp, "知らせ")); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v, want ErrConflict", err)
	}
	if evs := r.events(t); len(evs) != 0 {
		t.Fatalf("saved = %+v", evs)
	}
	if q := r.queued(t); len(q) != 0 {
		t.Fatalf("queued = %+v", q)
	}

	// どのタスクにもいないエージェント
	if err := r.m.Enqueue(context.Background(), agent.NewID(), fromEvent(timeline.FromApp, "知らせ")); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("err = %v, want ErrNotFound", err)
	}
}
