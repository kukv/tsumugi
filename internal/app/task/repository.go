// Package task はタスクのユースケースと、その保存先の interface を定義する。
package task

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/task"
)

// Repository はタスクの保存先。実装は infra/filestore に置く。
type Repository interface {
	List(ctx context.Context) ([]task.Task, error)
	// Find は id のタスクを返す。なければ domain.ErrNotFound。
	Find(ctx context.Context, id task.ID) (task.Task, error)
	// FindByAgent は id のエージェントを持つタスクを返す。なければ domain.ErrNotFound。
	FindByAgent(ctx context.Context, id agent.ID) (task.Task, error)
	Save(ctx context.Context, t task.Task) error
	// Update は id のタスクを読み、fn を当てて保存する。読んでから書くまでを他の更新と取り合わない。
	// fn は保存先の mutex の中で呼ばれるので、fn から保存先や git を呼ばない。
	Update(ctx context.Context, id task.ID, fn func(task.Task) (task.Task, error)) (task.Task, error)
	Delete(ctx context.Context, id task.ID) error
}
