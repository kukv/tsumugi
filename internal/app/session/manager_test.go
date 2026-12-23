package session_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/app/apptest"
	"github.com/kukv/tsumugi/internal/app/session"
	"github.com/kukv/tsumugi/internal/app/session/sessiontest"
	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/fspath"
	"github.com/kukv/tsumugi/internal/domain/repo"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
	"github.com/kukv/tsumugi/internal/domain/workspace"
	"github.com/kukv/tsumugi/internal/fspathtest"
)

var (
	now     = time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC)
	specEnv = []string{"TSUMUGI_BIN=/app/tsumugi"}
)

// must はテストの準備で値オブジェクトを作るときの補助。失敗したらテストごと落とす。
func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

type env struct {
	m     *session.Manager
	cli   *sessiontest.Adapter
	store *sessiontest.AgentStore
	tl    *sessiontest.Timeline
	box   *sessiontest.Outbox
	rec   *apptest.Recorder
	term  *sessiontest.Terminal
	cmds  *sessiontest.CommandStore
	id    agent.ID
	a     agent.Agent
}

// newTask はエージェント 1 体のタスクを作る。sid が空でなければセッション ID を持たせる。
func newTask(name, sid string) task.Task {
	ws := workspace.Open(must(workspace.NewName("alpha")), must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	a := agent.New(
		agent.NewID(),
		must(agent.NewName(name)),
		must(repo.NewPath(fspathtest.Path("/ghq/github.com/kukv/"+name))),
		must(fspath.NewAbs(fspathtest.Path("/ghq/github.com/kukv/"+name))),
		must(fspath.NewAbs(fspathtest.Path("/ws/alpha/tasks/fix-login/"+name))),
		must(branch.NewName("fix-login")),
		must(branch.NewName("main")),
	)
	if sid != "" {
		a = a.WithSession(must(agent.NewSessionID(sid)))
	}
	return task.CreateSolo(task.NewID(), ws, must(task.NewName("fix-login")), a)
}

func newEnv(t *testing.T, sid string) *env {
	t.Helper()
	return newEnvWith(t, newTask("tsumugi", sid))
}

// newEnvWith は tk を持つ環境を作る。id と a は tk の最初のエージェント。
func newEnvWith(t *testing.T, tk task.Task) *env {
	t.Helper()
	e := &env{
		cli:   &sessiontest.Adapter{},
		store: sessiontest.NewAgentStore(tk),
		tl:    sessiontest.NewTimeline(),
		box:   sessiontest.NewOutbox(),
		rec:   &apptest.Recorder{},
		term:  &sessiontest.Terminal{},
		cmds:  sessiontest.NewCommandStore(),
		id:    tk.Agents[0].ID,
		a:     tk.Agents[0],
	}
	e.m = session.NewManager(session.Deps{
		CLI:       e.cli,
		Agents:    e.store,
		Timeline:  e.tl,
		Outbox:    e.box,
		Publisher: e.rec,
		Terminal:  e.term,
		Commands:  e.cmds,
		Spec: func(_ task.Task, a agent.Agent) session.StartOptions {
			return session.StartOptions{Cwd: a.Worktree, SystemPrompt: "role", Env: specEnv}
		},
		Now: func() time.Time { return now },
	})
	t.Cleanup(e.m.StopAll)
	return e
}

// waitFor は cond が true になるまで待つ。プロセスからの記録は別の goroutine で扱われるため。
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}

func (e *env) waitStatus(t *testing.T, want agent.Status) {
	t.Helper()
	waitFor(t, "status "+string(want), func() bool { return e.m.Status(e.id) == want })
}

func (e *env) send(t *testing.T, text string) {
	t.Helper()
	if err := e.m.Send(context.Background(), e.id, text); err != nil {
		t.Fatal(err)
	}
}

func (e *env) events(t *testing.T) []timeline.Event {
	t.Helper()
	evs, err := e.tl.List(context.Background(), e.id)
	if err != nil {
		t.Fatal(err)
	}
	return evs
}

func (e *env) permissionItem(t *testing.T, requestID string) timeline.Item {
	t.Helper()
	items, err := e.m.Timeline(context.Background(), e.id)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range items {
		if it.Kind.IsPermission() && it.RequestID == requestID {
			return it
		}
	}
	t.Fatalf("no permission item %s in %+v", requestID, items)
	return timeline.Item{}
}

// describe は発行されたイベントを "event:<kind>" / "status:<status>" の列にする。
func describe(evs []app.Event) []string {
	out := make([]string, 0, len(evs))
	for _, ev := range evs {
		switch e := ev.(type) {
		case app.AgentEventAppended:
			out = append(out, "event:"+string(e.Event.Kind))
		case app.AgentStatusChanged:
			out = append(out, "status:"+string(e.Status))
		default:
			out = append(out, fmt.Sprintf("unknown:%T", ev))
		}
	}
	return out
}

func permissionEvent(requestID string) timeline.Event {
	return timeline.Event{
		Kind:      timeline.KindPermission,
		At:        now,
		RequestID: requestID,
		ToolName:  "Bash",
		Input:     json.RawMessage(`{"command":"git push"}`),
	}
}

func TestSendStartsWithResume(t *testing.T) {
	e := newEnv(t, "s1")
	e.send(t, "hello")

	starts := e.cli.Starts()
	if len(starts) != 1 || starts[0].Resume.String() != "s1" || starts[0].Cwd != e.a.Worktree {
		t.Fatalf("starts = %+v", starts)
	}
	if got := e.cli.Last().Sent(); !slices.Equal(got, []string{"hello"}) {
		t.Fatalf("sent = %v", got)
	}
	evs := e.events(t)
	if len(evs) != 1 || !evs[0].Kind.IsMessage() || !evs[0].Role.IsUser() || evs[0].Text != "hello" || !evs[0].At.Equal(now) {
		t.Fatalf("saved = %+v", evs)
	}
	published := e.rec.Events()
	if len(published) < 2 {
		t.Fatalf("published = %+v", published)
	}
	// 起動できてから会話に残す
	if ev, ok := published[1].(app.AgentEventAppended); !ok || ev.Agent != e.id || ev.Event.Text != "hello" {
		t.Fatalf("published[1] = %+v", published[1])
	}
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("status = %s", st)
	}
}

func TestSendFirstTimeNoResume(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "hello")

	if starts := e.cli.Starts(); len(starts) != 1 || !starts[0].Resume.IsZero() {
		t.Fatalf("starts = %+v", starts)
	}
	e.cli.Last().Emit(timeline.Event{Kind: timeline.KindSession, At: now, SessionID: "s2"})
	waitFor(t, "session saved", func() bool {
		tk, err := e.store.FindByAgent(context.Background(), e.id)
		if err != nil {
			t.Fatal(err)
		}
		a, err := tk.Agent(e.id)
		if err != nil {
			t.Fatal(err)
		}
		sid, ok := a.Session()
		return ok && sid.String() == "s2"
	})
}

func TestConcurrentSendStartsOnce(t *testing.T) {
	e := newEnv(t, "")
	var wg sync.WaitGroup
	errs := make(chan error, 10)
	for i := range 10 {
		wg.Go(func() { errs <- e.m.Send(context.Background(), e.id, fmt.Sprintf("m%d", i)) })
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if n := len(e.cli.Starts()); n != 1 {
		t.Fatalf("starts = %d", n)
	}
	if n := len(e.cli.Last().Sent()); n != 10 {
		t.Fatalf("sent = %d", n)
	}
	if n := len(e.events(t)); n != 10 {
		t.Fatalf("saved = %d", n)
	}
}

func TestPermissionFlow(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "push")
	p := e.cli.Last()

	p.Emit(permissionEvent("r1"))
	e.waitStatus(t, agent.StatusWaiting)
	if it := e.permissionItem(t, "r1"); !it.Permission.IsPending() {
		t.Fatalf("permission = %s", it.Permission)
	}

	if err := e.m.RespondPermission(context.Background(), e.id, "r1", true); err != nil {
		t.Fatal(err)
	}
	resp := p.Responses()
	if len(resp) != 1 || resp[0].RequestID != "r1" || !resp[0].Allow || string(resp[0].Input) != `{"command":"git push"}` {
		t.Fatalf("responses = %+v", resp)
	}
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("status = %s", st)
	}
	evs := e.events(t)
	last := evs[len(evs)-1]
	if !last.Kind.IsPermissionResolved() || last.RequestID != "r1" || !last.Outcome.IsAllow() {
		t.Fatalf("last saved = %+v", last)
	}
	if it := e.permissionItem(t, "r1"); !it.Permission.IsAllowed() {
		t.Fatalf("permission = %s", it.Permission)
	}

	// 拒否は決まった理由を添えて返す
	p.Emit(permissionEvent("r2"))
	e.waitStatus(t, agent.StatusWaiting)
	if err := e.m.RespondPermission(context.Background(), e.id, "r2", false); err != nil {
		t.Fatal(err)
	}
	resp = p.Responses()
	if len(resp) != 2 || resp[1].Allow || resp[1].DenyMessage != "利用者が拒否しました" {
		t.Fatalf("responses = %+v", resp)
	}
	if it := e.permissionItem(t, "r2"); !it.Permission.IsDenied() {
		t.Fatalf("permission = %s", it.Permission)
	}
}

// resolvedEvents は、保存した記録と発行した記録のうち、requestID の permission_resolved をそれぞれ返す。
func (e *env) resolvedEvents(t *testing.T, requestID string) (saved, published []timeline.Event) {
	t.Helper()
	for _, ev := range e.events(t) {
		if ev.Kind.IsPermissionResolved() && ev.RequestID == requestID {
			saved = append(saved, ev)
		}
	}
	for _, ev := range e.rec.Events() {
		if a, ok := ev.(app.AgentEventAppended); ok && a.Event.Kind.IsPermissionResolved() && a.Event.RequestID == requestID {
			published = append(published, a.Event)
		}
	}
	return saved, published
}

func cancelEvent(requestID string) timeline.Event {
	return timeline.Event{Kind: timeline.KindPermissionResolved, At: now, RequestID: requestID, Outcome: timeline.OutcomeExpired}
}

func TestCancelledPermissionExpires(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "push")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	e.waitStatus(t, agent.StatusWaiting)
	p.Emit(cancelEvent("r1"))
	p.Emit(cancelEvent("r1")) // 2 回目は記録しない
	p.Emit(timeline.Event{Kind: timeline.KindTurnEnd, At: now})
	e.waitStatus(t, agent.StatusIdle)

	if it := e.permissionItem(t, "r1"); !it.Permission.IsExpired() {
		t.Fatalf("permission = %s", it.Permission)
	}
	saved, published := e.resolvedEvents(t, "r1")
	if len(saved) != 1 || !saved[0].Outcome.IsExpired() || len(published) != 1 {
		t.Fatalf("saved = %+v, published = %+v", saved, published)
	}
	if err := e.m.RespondPermission(context.Background(), e.id, "r1", true); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("respond after cancel: err = %v", err)
	}
	if resp := p.Responses(); len(resp) != 0 {
		t.Fatalf("responses = %+v", resp)
	}
}

// 答えたのとすれ違って取り下げが届いても、答えた結果を残し、二重に記録しない。
func TestCancelAfterAnswerIsIgnored(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "push")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	e.waitStatus(t, agent.StatusWaiting)
	if err := e.m.RespondPermission(context.Background(), e.id, "r1", true); err != nil {
		t.Fatal(err)
	}
	p.Emit(cancelEvent("r1"))
	p.Emit(timeline.Event{Kind: timeline.KindTurnEnd, At: now})
	e.waitStatus(t, agent.StatusIdle)

	saved, published := e.resolvedEvents(t, "r1")
	if len(saved) != 1 || !saved[0].Outcome.IsAllow() || len(published) != 1 {
		t.Fatalf("saved = %+v, published = %+v", saved, published)
	}
}

// 取り下げを保存できなかったら発行もせず、待ちに残す。プロセスが終わったときに無効として記録される。
func TestCancelStaysPendingWhenSaveFails(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "push")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	e.waitStatus(t, agent.StatusWaiting)

	e.tl.FailAppend(errors.New("disk full"))
	p.Emit(cancelEvent("r1"))
	waitFor(t, "append rejected", func() bool { return e.tl.Rejected() == 1 })
	if it := e.permissionItem(t, "r1"); !it.Permission.IsPending() {
		t.Fatalf("permission = %s", it.Permission)
	}
	if _, published := e.resolvedEvents(t, "r1"); len(published) != 0 {
		t.Fatalf("published = %+v", published)
	}

	e.tl.FailAppend(nil)
	p.Close()
	e.waitStatus(t, agent.StatusStopped)
	saved, published := e.resolvedEvents(t, "r1")
	if len(saved) != 1 || !saved[0].Outcome.IsExpired() || len(published) != 1 {
		t.Fatalf("saved = %+v, published = %+v", saved, published)
	}
}

func TestStaysWaitingWhileAnotherIsPending(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "read")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	p.Emit(permissionEvent("r2"))
	waitFor(t, "r2 saved", func() bool { return len(e.events(t)) == 3 })

	if err := e.m.RespondPermission(context.Background(), e.id, "r1", true); err != nil {
		t.Fatal(err)
	}
	if st := e.m.Status(e.id); !st.IsWaiting() {
		t.Fatalf("after r1: status = %s", st)
	}
	// 答えた道具の結果が届いても、r2 の返事待ちは消えない
	p.Emit(timeline.Event{Kind: timeline.KindToolResult, At: now, ToolUseID: "t1", Output: "ok"})
	waitFor(t, "tool_result saved", func() bool { return len(e.events(t)) == 5 })
	if st := e.m.Status(e.id); !st.IsWaiting() {
		t.Fatalf("after tool_result: status = %s", st)
	}

	if err := e.m.RespondPermission(context.Background(), e.id, "r2", true); err != nil {
		t.Fatal(err)
	}
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("after r2: status = %s", st)
	}
}

// 確認が残ったままターンが終わっても、返事待ちの印を消さない(件数と通知には残っているため)。
func TestTurnEndKeepsWaitingWhilePending(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "push")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	p.Emit(timeline.Event{Kind: timeline.KindTurnEnd, At: now})
	waitFor(t, "turn_end saved", func() bool { return len(e.events(t)) == 3 })
	if st := e.m.Status(e.id); !st.IsWaiting() {
		t.Fatalf("after turn_end: status = %s", st)
	}

	// 次の指示を送っても、確認に答えるまでは返事待ちのまま
	e.send(t, "続けて")
	if st := e.m.Status(e.id); !st.IsWaiting() {
		t.Fatalf("after send: status = %s", st)
	}

	if err := e.m.RespondPermission(context.Background(), e.id, "r1", true); err != nil {
		t.Fatal(err)
	}
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("after r1: status = %s", st)
	}
}

func TestRespondUnknownRequest(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "hello")
	err := e.m.RespondPermission(context.Background(), e.id, "nope", true)
	if !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("err = %v", err)
	}
	if resp := e.cli.Last().Responses(); len(resp) != 0 {
		t.Fatalf("responses = %+v", resp)
	}
}

// askInput は AskUserQuestion の入力(手動の確認で届いた形)。
const askInput = `{"questions":[{"question":"好きな色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":""},{"label":"青","description":""}]}]}`

func questionEvent(requestID string) timeline.Event {
	return timeline.Event{Kind: timeline.KindPermission, At: now, RequestID: requestID, ToolName: "AskUserQuestion", Input: json.RawMessage(askInput)}
}

func (e *env) questionItem(t *testing.T, requestID string) timeline.Item {
	t.Helper()
	items, err := e.m.Timeline(context.Background(), e.id)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range items {
		if it.Kind.IsQuestion() && it.RequestID == requestID {
			return it
		}
	}
	t.Fatalf("no question item %s in %+v", requestID, items)
	return timeline.Item{}
}

func TestAnswerQuestion(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "色を聞いて")
	p := e.cli.Last()
	p.Emit(questionEvent("q1"))
	e.waitStatus(t, agent.StatusWaiting)
	if it := e.questionItem(t, "q1"); !it.Permission.IsPending() {
		t.Fatalf("permission = %s", it.Permission)
	}

	answers := map[string]string{"好きな色は？": "青"}
	if err := e.m.AnswerQuestion(context.Background(), e.id, "q1", answers); err != nil {
		t.Fatal(err)
	}
	resp := p.Responses()
	want := `{"answers":{"好きな色は？":"青"},"questions":[{"question":"好きな色は？","header":"色","multiSelect":false,"options":[{"label":"赤","description":""},{"label":"青","description":""}]}]}`
	if len(resp) != 1 || resp[0].RequestID != "q1" || !resp[0].Allow || string(resp[0].Input) != want {
		t.Fatalf("responses = %+v", resp)
	}
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("status = %s", st)
	}
	evs := e.events(t)
	last := evs[len(evs)-1]
	if !last.Kind.IsPermissionResolved() || last.RequestID != "q1" || !last.Outcome.IsAllow() || !maps.Equal(last.Answers, answers) {
		t.Fatalf("last saved = %+v", last)
	}
	if it := e.questionItem(t, "q1"); !it.Permission.IsAllowed() || !maps.Equal(it.Answers, answers) {
		t.Fatalf("question = %+v", it)
	}
	// 答えたあとは待っていないので、もう一度は答えられない
	if err := e.m.AnswerQuestion(context.Background(), e.id, "q1", answers); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("second answer: err = %v", err)
	}
}

func TestAnswerQuestionMissingAnswer(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "色を聞いて")
	p := e.cli.Last()
	p.Emit(questionEvent("q1"))
	e.waitStatus(t, agent.StatusWaiting)

	err := e.m.AnswerQuestion(context.Background(), e.id, "q1", map[string]string{"好きな色は？": ""})
	if !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("err = %v", err)
	}
	if resp := p.Responses(); len(resp) != 0 {
		t.Fatalf("responses = %+v", resp)
	}
	// 何も送っていないので、まだ待っている
	if it := e.questionItem(t, "q1"); !it.Permission.IsPending() {
		t.Fatalf("permission = %s", it.Permission)
	}
}

func TestAnswerQuestionUnknownRequest(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "hello")
	err := e.m.AnswerQuestion(context.Background(), e.id, "nope", map[string]string{"好きな色は？": "青"})
	if !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("err = %v", err)
	}
	if resp := e.cli.Last().Responses(); len(resp) != 0 {
		t.Fatalf("responses = %+v", resp)
	}
}

func TestAnswerQuestionNotAQuestion(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "push")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	e.waitStatus(t, agent.StatusWaiting)

	if err := e.m.AnswerQuestion(context.Background(), e.id, "r1", map[string]string{"x": "y"}); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("err = %v", err)
	}
	if resp := p.Responses(); len(resp) != 0 {
		t.Fatalf("responses = %+v", resp)
	}
}

func TestDeclineQuestion(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "色を聞いて")
	p := e.cli.Last()
	p.Emit(questionEvent("q1"))
	e.waitStatus(t, agent.StatusWaiting)

	if err := e.m.RespondPermission(context.Background(), e.id, "q1", false); err != nil {
		t.Fatal(err)
	}
	resp := p.Responses()
	if len(resp) != 1 || resp[0].Allow || resp[0].DenyMessage != "User declined" {
		t.Fatalf("responses = %+v", resp)
	}
	if it := e.questionItem(t, "q1"); !it.Permission.IsDenied() {
		t.Fatalf("permission = %s", it.Permission)
	}
}

func TestProcessDiesWhileWaiting(t *testing.T) {
	e := newEnv(t, "s1")
	e.send(t, "push")
	p := e.cli.Last()
	p.Emit(permissionEvent("r1"))
	e.waitStatus(t, agent.StatusWaiting)

	p.Close()
	e.waitStatus(t, agent.StatusStopped)

	evs := e.events(t)
	last := evs[len(evs)-1]
	if !last.Kind.IsPermissionResolved() || last.RequestID != "r1" || !last.Outcome.IsExpired() {
		t.Fatalf("last saved = %+v", last)
	}
	if it := e.permissionItem(t, "r1"); !it.Permission.IsExpired() {
		t.Fatalf("permission = %s", it.Permission)
	}
	got := describe(e.rec.Events())
	if tail := got[len(got)-2:]; !slices.Equal(tail, []string{"event:permission_resolved", "status:stopped"}) {
		t.Fatalf("published = %v", got)
	}
	if err := e.m.RespondPermission(context.Background(), e.id, "r1", true); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("respond after exit: err = %v", err)
	}

	e.send(t, "again")
	starts := e.cli.Starts()
	if len(starts) != 2 || starts[1].Resume.String() != "s1" {
		t.Fatalf("starts = %+v", starts)
	}
	if sent := e.cli.Last().Sent(); !slices.Equal(sent, []string{"again"}) {
		t.Fatalf("sent = %v", sent)
	}
}

func TestTurnEndGoesIdle(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "hello")
	p := e.cli.Last()
	p.Emit(timeline.Event{Kind: timeline.KindMessage, At: now, Role: timeline.RoleAssistant, Text: "done"})
	p.Emit(timeline.Event{Kind: timeline.KindTurnEnd, At: now, SessionID: "s1"})
	e.waitStatus(t, agent.StatusIdle)
}

func TestOpenInTerminal(t *testing.T) {
	e := newEnv(t, "s1")
	e.send(t, "hello")
	p := e.cli.Last()

	if err := e.m.OpenInTerminal(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	if n := p.Stops(); n != 1 {
		t.Fatalf("stops = %d", n)
	}
	if st := e.m.Status(e.id); !st.IsTerminal() {
		t.Fatalf("status = %s", st)
	}
	opens := e.term.Opens()
	wantArgv := e.cli.TerminalArgv(session.StartOptions{Cwd: e.a.Worktree, Resume: must(agent.NewSessionID("s1"))})
	if len(opens) != 1 || opens[0].Dir != e.a.Worktree || !slices.Equal(opens[0].Env, specEnv) || !slices.Equal(opens[0].Argv, wantArgv) {
		t.Fatalf("opens = %+v", opens)
	}

	err := e.m.Send(context.Background(), e.id, "from app")
	if !errors.Is(err, session.ErrInTerminal) || !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("send in terminal: err = %v", err)
	}
	if n := len(e.cli.Starts()); n != 1 {
		t.Fatalf("starts = %d", n)
	}

	if err := e.m.ReturnFromTerminal(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	if st := e.m.Status(e.id); !st.IsStopped() {
		t.Fatalf("status = %s", st)
	}
	e.send(t, "back")
	starts := e.cli.Starts()
	if len(starts) != 2 || starts[1].Resume.String() != "s1" {
		t.Fatalf("starts = %+v", starts)
	}
}

func TestOpenInTerminalWithoutSession(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "hello")
	p := e.cli.Last()

	err := e.m.OpenInTerminal(context.Background(), e.id)
	if !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("err = %v", err)
	}
	if p.Stops() != 0 || len(e.term.Opens()) != 0 {
		t.Fatalf("stops=%d opens=%+v", p.Stops(), e.term.Opens())
	}
	if st := e.m.Status(e.id); !st.IsWorking() {
		t.Fatalf("status = %s", st)
	}
}

func TestOpenInTerminalOpenFails(t *testing.T) {
	e := newEnv(t, "s1")
	e.term.Err = errors.New("boom")
	err := e.m.OpenInTerminal(context.Background(), e.id)
	if err == nil {
		t.Fatal("want error")
	}
	if st := e.m.Status(e.id); !st.IsStopped() {
		t.Fatalf("status = %s", st)
	}
	// stopped に戻っているので、アプリから送れる
	e.send(t, "hello")
}

func TestSendDoesNotStartWhenPrepareFails(t *testing.T) {
	e := newEnv(t, "")
	refused := fmt.Errorf("%w: フックが働くことを確かめられないため、エージェントを起動しません: x", domain.ErrConflict)
	e.cli.FailPrepare(refused)

	if err := e.m.Send(context.Background(), e.id, "hello"); !errors.Is(err, refused) {
		t.Fatalf("err = %v, want %v", err, refused)
	}
	if n := len(e.cli.Starts()); n != 0 {
		t.Fatalf("starts = %d, want 0", n)
	}
	if st := e.m.Status(e.id); !st.IsStopped() {
		t.Fatalf("status = %s", st)
	}
	if got := describe(e.rec.Events()); !slices.Contains(got, "status:stopped") {
		t.Fatalf("published = %v, want status:stopped", got)
	}
}

func TestStartUsesPreparedOptions(t *testing.T) {
	e := newEnv(t, "")
	e.cli.AddOnPrepare("PREPARED=1")
	e.send(t, "hello")

	starts := e.cli.Starts()
	want := append(slices.Clone(specEnv), "PREPARED=1")
	if len(starts) != 1 || !slices.Equal(starts[0].Env, want) {
		t.Fatalf("starts = %+v, want env %v", starts, want)
	}
}

func TestOpenInTerminalDoesNotOpenWhenPrepareFails(t *testing.T) {
	e := newEnv(t, "s1")
	refused := fmt.Errorf("%w: Git Bash が見つかりません", domain.ErrConflict)
	e.cli.FailPrepare(refused)

	if err := e.m.OpenInTerminal(context.Background(), e.id); !errors.Is(err, refused) {
		t.Fatalf("err = %v, want %v", err, refused)
	}
	if opens := e.term.Opens(); len(opens) != 0 {
		t.Fatalf("opens = %+v", opens)
	}
	tk, err := e.store.FindByAgent(context.Background(), e.id)
	if err != nil {
		t.Fatal(err)
	}
	if a, err := tk.Agent(e.id); err != nil || a.InTerminal {
		t.Fatalf("agent = %+v, err = %v: ターミナルで操作中を保存しないはず", a, err)
	}
	if st := e.m.Status(e.id); !st.IsStopped() {
		t.Fatalf("status = %s", st)
	}
}

func TestPublishOrder(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "hello")
	want := []string{"status:starting", "event:message", "status:working"}
	if got := describe(e.rec.Events()); !slices.Equal(got, want) {
		t.Fatalf("published = %v, want %v", got, want)
	}

	p := e.cli.Last()
	p.Emit(timeline.Event{Kind: timeline.KindMessage, At: now, Role: timeline.RoleAssistant, Text: "ok"})
	p.Emit(timeline.Event{Kind: timeline.KindToolUse, At: now, ToolUseID: "t1", ToolName: "Read"})
	p.Emit(timeline.Event{Kind: timeline.KindTurnEnd, At: now})
	e.waitStatus(t, agent.StatusIdle)
	want = append(want, "event:message", "event:tool_use", "event:turn_end", "status:idle")
	if got := describe(e.rec.Events()); !slices.Equal(got, want) {
		t.Fatalf("published = %v, want %v", got, want)
	}

	// 保存に失敗したら発行しない
	boom := errors.New("disk full")
	e.tl.FailAppend(boom)
	if err := e.m.Send(context.Background(), e.id, "lost"); !errors.Is(err, boom) {
		t.Fatalf("send: err = %v", err)
	}
	if sent := p.Sent(); !slices.Equal(sent, []string{"hello"}) {
		t.Fatalf("sent = %v", sent)
	}
	p.Emit(timeline.Event{Kind: timeline.KindToolUse, At: now, ToolUseID: "t2", ToolName: "Read"})
	waitFor(t, "failed append of tool_use", func() bool { return e.tl.Rejected() == 2 })
	e.tl.FailAppend(nil)
	p.Emit(timeline.Event{Kind: timeline.KindMessage, At: now, Role: timeline.RoleAssistant, Text: "after"})
	e.waitStatus(t, agent.StatusWorking)
	want = append(want, "event:message", "status:working")
	if got := describe(e.rec.Events()); !slices.Equal(got, want) {
		t.Fatalf("published = %v, want %v", got, want)
	}
}

func TestStopAll(t *testing.T) {
	e := newEnv(t, "")
	other := newTask("relaydesk", "")
	if err := e.store.Save(context.Background(), other); err != nil {
		t.Fatal(err)
	}
	otherID := other.Agents[0].ID
	e.send(t, "a")
	p1 := e.cli.Last()
	if err := e.m.Send(context.Background(), otherID, "b"); err != nil {
		t.Fatal(err)
	}
	p2 := e.cli.Last()

	e.m.StopAll()
	if p1.Stops() != 1 || p2.Stops() != 1 {
		t.Fatalf("stops = %d, %d", p1.Stops(), p2.Stops())
	}
	if !e.m.Status(e.id).IsStopped() || !e.m.Status(otherID).IsStopped() {
		t.Fatalf("status = %s, %s", e.m.Status(e.id), e.m.Status(otherID))
	}
	// 止めたものに Stop を呼んでもよい(task.Service.Close が呼ぶ)
	if err := e.m.Stop(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
}

// オーケストレーターの会話は BuildOrchestrator で組む: 利用者がエージェントに書いた文の写しは出ない。
func TestTimelineOfOrchestrator(t *testing.T) {
	ws := workspace.Open(must(workspace.NewName("alpha")), must(fspath.NewAbs(fspathtest.Path("/ws/alpha"))), nil)
	name := must(task.NewName("fix-login"))
	o := agent.NewOrchestrator(agent.NewID(), task.DirFor(ws, name))
	tk := task.CreateOrchestrated(task.NewID(), ws, name, o, nil)
	tk.Agents = []agent.Agent{newTask("tsumugi", "").Agents[0]}
	e := newEnvWith(t, tk)
	ctx := context.Background()
	for _, ev := range []timeline.Event{
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, To: "tsumugi", Text: "止めて"},
		{Kind: timeline.KindMessage, Role: timeline.RoleUser, Text: "まとめて"},
	} {
		if err := e.tl.Append(ctx, o.ID, ev); err != nil {
			t.Fatal(err)
		}
	}
	items, err := e.m.Timeline(ctx, o.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Text != "まとめて" {
		t.Fatalf("写しは出ず、利用者の発言だけが残るはず: %+v", items)
	}
}

// タスクを閉じたあとに画面が取り直しても、消えたエージェントの会話は空で返す(記録も消えているので、エラーの画面を出さない)。
func TestTimelineOfRemovedAgentIsEmpty(t *testing.T) {
	e := newEnv(t, "")
	items, err := e.m.Timeline(context.Background(), agent.NewID())
	if err != nil || len(items) != 0 {
		t.Fatalf("空で返すはず: %+v, %v", items, err)
	}
}

func commands(names ...string) []command.Command {
	cmds := make([]command.Command, 0, len(names))
	for _, n := range names {
		cmds = append(cmds, command.Command{Name: n})
	}
	return cmds
}

func (e *env) waitCommands(t *testing.T, want []command.Command) {
	t.Helper()
	waitFor(t, "commands", func() bool { return slices.Equal(e.m.Commands(context.Background(), e.id), want) })
}

// 起動したプロセスが知らせた一覧から、入力欄で使えるものだけを返し、知らせた一覧はそのまま最後の一覧として残す。
func TestCommandsFromOwnProcess(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "hello")
	e.cli.Last().EmitCommands(commands("compact", "doctor"))

	e.waitCommands(t, commands("compact"))
	waitFor(t, "saved", func() bool { return slices.Equal(e.cmds.Saved(), commands("compact", "doctor")) })
}

// まだ起動していないエージェントは、最後に取れた一覧を返す。
func TestCommandsFallBackToLast(t *testing.T) {
	e := newEnv(t, "")
	if err := e.cmds.SaveLast(context.Background(), commands("review-skill")); err != nil {
		t.Fatal(err)
	}
	if got := e.m.Commands(context.Background(), e.id); !slices.Equal(got, commands("review-skill")) {
		t.Fatalf("最後の一覧を返すはず: %+v", got)
	}
}

// 止めたあとも自分の一覧を返す。別のエージェントがあとで別の一覧を保存しても、自分のものが先。
func TestCommandsKeepAfterStop(t *testing.T) {
	e := newEnv(t, "")
	e.send(t, "hello")
	e.cli.Last().EmitCommands(commands("compact"))
	e.waitCommands(t, commands("compact"))

	if err := e.m.Stop(context.Background(), e.id); err != nil {
		t.Fatal(err)
	}
	if err := e.cmds.SaveLast(context.Background(), commands("other")); err != nil {
		t.Fatal(err)
	}
	if got := e.m.Commands(context.Background(), e.id); !slices.Equal(got, commands("compact")) {
		t.Fatalf("自分の一覧を返すはず: %+v", got)
	}
}

// 最後の一覧を読めなくても、エラーにせず空で返す。
func TestCommandsEmptyWhenStoreBroken(t *testing.T) {
	e := newEnv(t, "")
	e.cmds.FailLast(errors.New("broken"))
	got := e.m.Commands(context.Background(), e.id)
	if got == nil || len(got) != 0 {
		t.Fatalf("空(非 nil)のはず: %#v", got)
	}
}

// 一覧を知らせずにプロセスが終わっても、見張りは終わり、最後の一覧を返す。
func TestCommandsWatcherEndsWithoutList(t *testing.T) {
	e := newEnv(t, "")
	if err := e.cmds.SaveLast(context.Background(), commands("review-skill")); err != nil {
		t.Fatal(err)
	}
	e.send(t, "hello")
	e.cli.Last().Close()
	e.waitStatus(t, agent.StatusStopped)

	if got := e.m.Commands(context.Background(), e.id); !slices.Equal(got, commands("review-skill")) {
		t.Fatalf("最後の一覧を返すはず: %+v", got)
	}
}
