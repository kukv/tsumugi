package desktop

import (
	"log/slog"
	"sync"
	"time"

	"github.com/kukv/tsumugi/internal/app"
)

const (
	// publishBuffer は Emit を待たずに溜めておけるイベントの数。超えた分は捨ててログに残す。
	publishBuffer = 1024
	// closeTimeout は Close が送る goroutine の終わりを待つ上限。
	closeTimeout = time.Second
)

// agentEventData は "agent:event" の中身。中身は載せず、画面が時系列を取り直す。
type agentEventData struct {
	AgentID string `json:"agentId"`
	Kind    string `json:"kind"`
}

// agentStatusData は "agent:status" の中身。画面はツリーを取り直す。
type agentStatusData struct {
	AgentID string `json:"agentId"`
	Status  string `json:"status"`
}

// taskChangedData は "task:changed" の中身。タスクの形(エージェントの増減)か表示名が変わったので、画面はツリーを取り直す。
type taskChangedData struct {
	TaskID string `json:"taskId"`
}

type emission struct {
	name string
	data any
}

// Publisher は app.Publisher の実装で、イベントを Wails のイベントとして画面に送る。
//
// Publish は session.Manager がエージェントごとの mutex を持ったまま呼ぶので、決して待たない。
// 溜めたイベントは 1 つの goroutine が順に Emit する。溜めきれないときは捨てる(画面は次のイベントで取り直す)。
type Publisher struct {
	emit   func(name string, data any)
	queue  chan emission
	stop   chan struct{}
	done   chan struct{}
	closer sync.Once
}

// NewPublisher は emit で送る Publisher を作り、送る goroutine を立てる。止めるときは Close を呼ぶ。
func NewPublisher(emit func(name string, data any)) *Publisher {
	p := &Publisher{
		emit:  emit,
		queue: make(chan emission, publishBuffer),
		stop:  make(chan struct{}),
		done:  make(chan struct{}),
	}
	go p.run()
	return p
}

func (p *Publisher) run() {
	defer close(p.done)
	for {
		select {
		case <-p.stop:
			return
		case e := <-p.queue:
			p.emit(e.name, e.data)
		}
	}
}

// Publish はイベントを溜めて、すぐに戻る。Close のあとは何もしない。
func (p *Publisher) Publish(e app.Event) {
	var em emission
	switch ev := e.(type) {
	case app.AgentEventAppended:
		em = emission{"agent:event", agentEventData{AgentID: ev.Agent.String(), Kind: string(ev.Event.Kind)}}
	case app.AgentStatusChanged:
		em = emission{"agent:status", agentStatusData{AgentID: ev.Agent.String(), Status: string(ev.Status)}}
	case app.TaskChanged:
		em = emission{"task:changed", taskChangedData{TaskID: ev.Task.String()}}
	default:
		slog.Error("知らない種類のイベントです", "event", e)
		return
	}
	select {
	case <-p.stop:
	case p.queue <- em:
	default:
		slog.Warn("画面へのイベントが溜まりすぎたので捨てます", "name", em.name)
	}
}

// Close は送る goroutine を止め、closeTimeout まで終わるのを待つ。まだ送っていないイベントは捨てる。何度呼んでもよい。
// Wails は PostShutdown をメインスレッドで呼び、Emit はメインスレッドが画面へ送るのを待って詰まることがあるので、
// 待ち続けるとアプリが終われなくなる。
func (p *Publisher) Close() {
	p.closer.Do(func() { close(p.stop) })
	select {
	case <-p.done:
	case <-time.After(closeTimeout):
		slog.Warn("画面へのイベントの送り手が止まらないまま終了します")
	}
}
