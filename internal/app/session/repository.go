// Package session はエージェントのセッション(プロセスの管理と記録)を扱う。
package session

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/agent"
	"github.com/kukv/tsumugi/internal/domain/timeline"
)

// TimelineRepository はエージェントごとの記録の保存先。実装は infra/filestore に置く。
type TimelineRepository interface {
	Append(ctx context.Context, id agent.ID, ev timeline.Event) error
	// List は記録を古い順に返す。ファイルがなければ空。
	List(ctx context.Context, id agent.ID) ([]timeline.Event, error)
	// Delete は記録を消す。ファイルがなくても nil。
	Delete(ctx context.Context, id agent.ID) error
}
