package settings

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// Dirs は置き場所のディレクトリの操作。実装は infra/workspacedir に置く。
type Dirs interface {
	// EnsureDir は dir を無ければ作る。すでにあれば何もしない。
	EnsureDir(ctx context.Context, dir fspath.Abs) error
}
