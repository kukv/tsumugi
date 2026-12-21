package desktop

import (
	"sync/atomic"
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

type emitted struct {
	name string
	data any
}

func TestPublisher(t *testing.T) {
	id := must(agent.ParseID("0193f3a0-0000-7000-8000-000000000002"))
	release := make(chan struct{})
	out := make(chan emitted, 8)
	p := NewPublisher(func(name string, data any) {
		<-release // Emit が詰まっていても Publish は待たないことを確かめる
		out <- emitted{name, data}
	})

	published := make(chan struct{})
	go func() {
		p.Publish(app.AgentEventAppended{Agent: id, Event: timeline.Event{Kind: timeline.KindToolUse}})
		p.Publish(app.AgentStatusChanged{Agent: id, Status: agent.StatusWorking})
		close(published)
	}()
	select {
	case <-published:
	case <-time.After(time.Second):
		t.Fatal("Publish blocked while Emit was blocked")
	}
	close(release)

	want := []emitted{
		{"agent:event", agentEventData{AgentID: id.String(), Kind: "tool_use"}},
		{"agent:status", agentStatusData{AgentID: id.String(), Status: "working"}},
	}
	for i, w := range want {
		select {
		case got := <-out:
			if got != w {
				t.Errorf("emit[%d] = %+v, want %+v", i, got, w)
			}
		case <-time.After(time.Second):
			t.Fatalf("emit[%d] did not arrive", i)
		}
	}

	p.Close()
	// 止めたあとの Publish は捨てるだけで、詰まりも panic もしない
	p.Publish(app.AgentStatusChanged{Agent: id, Status: agent.StatusStopped})
	p.Close()
}

// emit が戻らなくても、Close はメインスレッドを長く止めずに戻る
func TestPublisherCloseDoesNotWaitForStuckEmit(t *testing.T) {
	stuck := make(chan struct{})
	t.Cleanup(func() { close(stuck) })
	entered := make(chan struct{}, 1)
	p := NewPublisher(func(string, any) {
		entered <- struct{}{}
		<-stuck
	})
	p.Publish(app.AgentStatusChanged{Status: agent.StatusWorking})
	<-entered

	start := time.Now()
	p.Close()
	if d := time.Since(start); d > 1500*time.Millisecond {
		t.Fatalf("Close took %v", d)
	}
}

// 溜めきれないときは捨てて、Publish はすぐに戻る
func TestPublisherDropsWhenFull(t *testing.T) {
	release := make(chan struct{})
	var count atomic.Int64
	p := NewPublisher(func(string, any) {
		<-release
		count.Add(1)
	})
	t.Cleanup(p.Close)
	start := time.Now()
	for range publishBuffer + 100 {
		p.Publish(app.AgentStatusChanged{Status: agent.StatusWorking})
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("Publish blocked for %v", d)
	}
	close(release)
	// 溜まっている分が送り終わるのを待つ
	time.Sleep(200 * time.Millisecond)
	// emit 中の 1 件とバッファの分だけが送られ、残りは捨てられる
	if got := count.Load(); got < publishBuffer || got > publishBuffer+1 {
		t.Fatalf("emitted %d, want %d or %d", got, publishBuffer, publishBuffer+1)
	}
}

func TestPublisherTaskChanged(t *testing.T) {
	id := must(task.ParseID("0193f3a0-0000-7000-8000-000000000001"))
	out := make(chan emitted, 1)
	p := NewPublisher(func(name string, data any) { out <- emitted{name, data} })
	t.Cleanup(p.Close)

	p.Publish(app.TaskChanged{Task: id})
	select {
	case got := <-out:
		if want := (emitted{"task:changed", taskChangedData{TaskID: id.String()}}); got != want {
			t.Fatalf("emit = %+v, want %+v", got, want)
		}
	case <-time.After(time.Second):
		t.Fatal("task:changed did not arrive")
	}
}
