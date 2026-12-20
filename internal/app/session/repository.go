// Package session はエージェントのセッション(プロセスの管理と記録)を扱う。
package session

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// AgentStore はエージェントを持つタスクの読み書き。実装は infra/filestore(task.Repository と同じもの)。
type AgentStore interface {
	// FindByAgent は id のエージェントを持つタスクを返す。なければ domain.ErrNotFound。
	FindByAgent(ctx context.Context, id agent.ID) (task.Task, error)
	Save(ctx context.Context, t task.Task) error
}

// TimelineRepository はエージェントごとの記録の保存先。実装は infra/filestore に置く。
type TimelineRepository interface {
	Append(ctx context.Context, id agent.ID, ev timeline.Event) error
	// List は記録を古い順に返す。ファイルがなければ空。
	List(ctx context.Context, id agent.ID) ([]timeline.Event, error)
	// Delete は記録を消す。ファイルがなくても nil。
	Delete(ctx context.Context, id agent.ID) error
}
