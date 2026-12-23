// Package settings は設定のユースケースと、その保存先の interface を定義する。
package settings

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/settings"
)

// Repository は設定の保存先。実装は infra/filestore に置く。
type Repository interface {
	// Load は保存した設定を返す。保存がなければゼロ値(ターミナルのコマンドもゼロ値)。
	Load(ctx context.Context) (settings.Settings, error)
	Save(ctx context.Context, s settings.Settings) error
}
