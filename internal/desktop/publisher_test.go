package desktop

import (
	"testing"
	"time"

	"github.com/kukv/tsumugi/internal/app"
	"github.com/kukv/tsumugi/internal/domain/agent"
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
