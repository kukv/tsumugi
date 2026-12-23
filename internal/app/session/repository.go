// Package session はエージェントのセッション(プロセスの管理と記録)を扱う。
package session

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/command"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// AgentStore はエージェントを持つタスクの読み書き。実装は infra/filestore(task.Repository と同じもの)。
type AgentStore interface {
	// FindByAgent は id のエージェントを持つタスクを返す。なければ domain.ErrNotFound。
	FindByAgent(ctx context.Context, id agent.ID) (task.Task, error)
	// Update は id のタスクを読み、fn を当てて保存する。読んでから書くまでを他の更新と取り合わない。
	// fn は保存先の mutex の中で呼ばれるので、fn から保存先を呼ばない。
	Update(ctx context.Context, id task.ID, fn func(task.Task) (task.Task, error)) (task.Task, error)
}

// TimelineRepository はエージェントごとの記録の保存先。実装は infra/filestore に置く。
type TimelineRepository interface {
	Append(ctx context.Context, id agent.ID, ev timeline.Event) error
	// List は記録を古い順に返す。ファイルがなければ空。
	List(ctx context.Context, id agent.ID) ([]timeline.Event, error)
	// Delete は記録を消す。ファイルがなくても nil。
	Delete(ctx context.Context, id agent.ID) error
}

// Outbox はターミナルで操作中などで、まだ CLI に流していないメッセージの溜め置き。実装は infra/filestore に置く。
type Outbox interface {
	// Push は id の溜め置きの末尾に ev を積む。
	Push(ctx context.Context, id agent.ID, ev timeline.Event) error
	// Prepend は id の溜め置きの先頭に、evs を並びのまま積む。
	Prepend(ctx context.Context, id agent.ID, evs []timeline.Event) error
	// List は id の溜め置きを古い順に返す。無ければ空。
	List(ctx context.Context, id agent.ID) ([]timeline.Event, error)
	// Drop は id の溜め置きを先頭から n 件消す。
	Drop(ctx context.Context, id agent.ID, n int) error
}

// CommandStore は最後に取れたコマンドの一覧の保存先。実装は infra/filestore に置く。
type CommandStore interface {
	// Last は最後に保存した一覧を返す。まだ保存していなければ空。
	Last(ctx context.Context) ([]command.Command, error)
	SaveLast(ctx context.Context, cmds []command.Command) error
}
