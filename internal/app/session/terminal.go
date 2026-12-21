package session

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// Terminal はユーザーのターミナルでコマンドを開く外部境界。実装は infra/terminal に置く。
type Terminal interface {
	// Open は dir に移り、env を足して argv を実行するターミナルを開く。
	// ターミナルのセッションが終わるのは待たない。
	Open(ctx context.Context, dir fspath.Abs, env []string, argv []string) error
}
