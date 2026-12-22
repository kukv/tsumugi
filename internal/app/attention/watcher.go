// Package attention は返事を待っている許可確認を見張り、通知とバッジをいつ出していつ消すかを決める。
package attention

import (
	"context"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// closeTimeout は Close が goroutine の終わりを待つ上限。
const closeTimeout = time.Second

// Request は返事を待っている許可確認の指し方。
type Request struct {
	Task      task.ID
	Agent     agent.ID
	RequestID string
}

// Notice は 1 件の通知。
type Notice struct {
	Request Request
	Title   string
	Body    string
}

// Notifier は通知を出す先。どちらも時間がかかってよい。
type Notifier interface {
	Notify(n Notice) error
	// Withdraw は出した通知を消す。
	Withdraw(r Request) error
}

// Badge はアプリのアイコンに付ける件数。
type Badge interface {
	SetCount(n int) error // 0 なら消す
}

// Tasks はエージェントのいるタスクを引く。
type Tasks interface {
	FindByAgent(ctx context.Context, id agent.ID) (task.Task, error)
}

type Deps struct {
	Tasks    Tasks
	Notifier Notifier
	Badge    Badge
	Focused  func() bool // アプリの窓が前面か
}

// ask は返事を待っている許可確認。同じ ID の確認が出直しても別の確認として扱えるよう、ポインタで見分ける。
type ask struct {
	agent agent.ID
	event timeline.Event
}

func (a *ask) is(id agent.ID, requestID string) bool {
	return a.agent == id && a.event.RequestID == requestID
}

// handled は goroutine が扱い終えた確認。
type handled struct {
	ask      *ask
	request  Request
	notified bool // Notify を呼んだ(エラーでも true)。見ていたときと、タスクが分からなかったときは false
}

// Watcher は app.Publisher として記録を受け、返事待ちの一覧を持つ。
//
// Publish は session.Manager がエージェントごとの mutex を持ったまま呼ぶので、一覧を変えて合図するだけで待たない。
// 1 つの goroutine が、いまの一覧と知らせ済みの一覧の差から、バッジを変え、通知を消し、通知を出す。
// Deps の呼び出しは待たされうるので、必ずその goroutine から、mu を持たずに呼ぶ。
type Watcher struct {
	d    Deps
	wake chan struct{} // 容量 1。goroutine は毎回いまの一覧の全体を見るので、溜まっていれば捨ててよい
	done chan struct{}

	mu        sync.Mutex
	asks      []*ask // 届いた順
	viewing   agent.ID
	isViewing bool
	cancel    context.CancelFunc // Start するまで nil
	closed    bool

	// ここから下は goroutine だけが触る
	count   int
	handled []handled
}

func NewWatcher(d Deps) *Watcher {
	return &Watcher{d: d, wake: make(chan struct{}, 1), done: make(chan struct{})}
}

// Publish は返事待ちの一覧を直して、すぐに戻る。
func (w *Watcher) Publish(e app.Event) {
	switch ev := e.(type) {
	case app.AgentEventAppended:
		switch {
		case ev.Event.Kind.IsPermission():
			w.add(ev.Agent, ev.Event)
		case ev.Event.Kind.IsPermissionResolved():
			w.drop(func(a *ask) bool { return a.is(ev.Agent, ev.Event.RequestID) })
		}
	case app.AgentStatusChanged:
		// 返事の保存に失敗すると permission_resolved は届かない。止まったエージェントの確認にはもう答えられないので、まとめて外す
		if !ev.Status.IsRunning() {
			w.drop(func(a *ask) bool { return a.agent == ev.Agent })
		}
	}
}

func (w *Watcher) add(id agent.ID, ev timeline.Event) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if slices.ContainsFunc(w.asks, func(a *ask) bool { return a.is(id, ev.RequestID) }) {
		return
	}
	w.asks = append(w.asks, &ask{agent: id, event: ev})
	w.signal()
}

func (w *Watcher) drop(match func(*ask) bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.asks = slices.DeleteFunc(w.asks, match)
	w.signal()
}

func (w *Watcher) signal() {
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

// SetViewing は画面が出している会話を伝える。ok が false なら、どの会話も出していない。
func (w *Watcher) SetViewing(id agent.ID, ok bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.viewing, w.isViewing = id, ok
}

// Start は差を反映する goroutine を立てる。2 度目からと、Close のあとは何もしない。
func (w *Watcher) Start() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed || w.cancel != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	w.cancel = cancel
	go w.run(ctx)
}

// Close は goroutine を止め、closeTimeout まで終わるのを待つ。Start の前でも、何度呼んでもよい。
// Wails は終了時にメインスレッドで呼び、バッジの設定はメインスレッドを待って詰まることがあるので、待ち続けない。
func (w *Watcher) Close() {
	w.mu.Lock()
	w.closed = true
	cancel := w.cancel
	w.mu.Unlock()
	if cancel == nil {
		return
	}
	cancel()
	select {
	case <-w.done:
	case <-time.After(closeTimeout):
		slog.Warn("返事待ちの見張りが止まらないまま終了します")
	}
}

func (w *Watcher) run(ctx context.Context) {
	defer close(w.done)
	for ctx.Err() == nil {
		if w.step(ctx) {
			continue
		}
		select {
		case <-ctx.Done():
		case <-w.wake:
		}
	}
}

// step はいまの一覧と知らせ済みの一覧の差を 1 つだけ反映する。差がなければ false。
// 通知を 1 件出すのに数秒かかることがあるので、1 つ反映するごとに一覧を見直し、そのあいだに片づいた確認を知らせない。
func (w *Watcher) step(ctx context.Context) bool {
	w.mu.Lock()
	asks := slices.Clone(w.asks)
	w.mu.Unlock()

	// 時間のかかる通知より、バッジを先に合わせる。失敗しても、件数が次に変わるまで繰り返さない
	if n := len(asks); n != w.count {
		w.count = n
		if err := w.d.Badge.SetCount(n); err != nil {
			slog.Error("返事待ちの件数をバッジに出せません", "count", n, "err", err)
		}
		return true
	}
	if i := slices.IndexFunc(w.handled, func(h handled) bool { return !slices.Contains(asks, h.ask) }); i >= 0 {
		gone := w.handled[i]
		w.handled = slices.Delete(w.handled, i, i+1)
		if gone.notified {
			if err := w.d.Notifier.Withdraw(gone.request); err != nil {
				slog.Error("返事待ちの通知を消せません", "agent", gone.request.Agent.String(), "err", err)
			}
		}
		return true
	}
	// 届いた順に扱い、消えた確認は上で除いたので、handled は asks の先頭からの並びと同じ
	if len(w.handled) < len(asks) {
		w.handled = append(w.handled, w.handle(ctx, asks[len(w.handled)]))
		return true
	}
	return false
}

// handle は新しい確認を通知する。見ている会話の確認と、通知に失敗した確認も、扱い終えたことにして繰り返さない。
func (w *Watcher) handle(ctx context.Context, a *ask) handled {
	h := handled{ask: a}
	if w.isSeen(a.agent) {
		return h
	}
	n, err := w.notice(ctx, a)
	if err != nil {
		slog.Error("返事待ちのエージェントのタスクが分からないので通知しません", "agent", a.agent.String(), "err", err)
		return h
	}
	// 上で待っているあいだに Close されていたら出さない。終了時に通知を全部消したあとで、また出てしまうため
	if ctx.Err() != nil {
		return h
	}
	// 時間切れなどのエラーでも通知は出ていることがあるので、結果によらず、片づいたら消す
	h.request, h.notified = n.Request, true
	if err := w.d.Notifier.Notify(n); err != nil {
		slog.Error("返事待ちを通知できません", "agent", a.agent.String(), "err", err)
	}
	return h
}

// isSeen は利用者が今まさにその会話を見ているか(会話を選んでいて、窓が前面にある)を返す。
func (w *Watcher) isSeen(id agent.ID) bool {
	w.mu.Lock()
	selected := w.isViewing && w.viewing == id
	w.mu.Unlock()
	return selected && w.d.Focused()
}

func (w *Watcher) notice(ctx context.Context, a *ask) (Notice, error) {
	t, err := w.d.Tasks.FindByAgent(ctx, a.agent)
	if err != nil {
		return Notice{}, err
	}
	ag, err := t.Agent(a.agent)
	if err != nil {
		return Notice{}, err
	}
	name := ag.Name.String()
	if ag.Role.IsOrchestrator() {
		name = "オーケストレーター"
	}
	return Notice{
		Request: Request{Task: t.ID, Agent: a.agent, RequestID: a.event.RequestID},
		Title:   t.Name.String() + " / " + name,
		Body:    a.event.AskText(),
	}, nil
}
