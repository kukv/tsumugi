package settings

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/settings"
)

// Service は設定のユースケース。
type Service struct {
	r Repository
}

func NewService(r Repository) *Service { return &Service{r: r} }

// Get は保存した設定を返す。保存がなければ settings.Default()。
func (s *Service) Get(ctx context.Context) (settings.Settings, error) {
	return s.r.Load(ctx)
}

func (s *Service) Save(ctx context.Context, st settings.Settings) error {
	return s.r.Save(ctx, st)
}
