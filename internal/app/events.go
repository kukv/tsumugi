// Package app はユースケースの層。画面に知らせるイベントと、その発行先の interface を定義する。
package app

import (
	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// Event は画面に知らせる出来事。
// 種類を足すときは desktop.Publisher の Wails のイベント名と、画面の無効化も合わせて足す。
type Event interface{ isEvent() }

// AgentEventAppended はエージェントの記録が 1 件保存されたことを表す。
type AgentEventAppended struct {
	Agent agent.ID
	Event timeline.Event
}

// AgentStatusChanged はエージェントの状態が変わったことを表す。
type AgentStatusChanged struct {
	Agent  agent.ID
	Status agent.Status
}

// TaskChanged はタスクの形(エージェントの増減、ブランチ)か表示名が変わって保存されたことを表す。
type TaskChanged struct {
	Task task.ID
}

func (AgentEventAppended) isEvent() {}
func (AgentStatusChanged) isEvent() {}
func (TaskChanged) isEvent()        {}

// Publisher はイベントの発行先。実装は desktop.Publisher。保存が成功した後にだけ呼ぶ。
type Publisher interface {
	Publish(e Event)
}

// Publishers は受け取ったイベントを、全部の発行先に並べた順に発行する。
type Publishers []Publisher

func (ps Publishers) Publish(e Event) {
	for _, p := range ps {
		p.Publish(e)
	}
}
