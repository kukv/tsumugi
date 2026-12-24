package settings

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/settings"
)

// Service は設定のユースケース。
type Service struct {
	r Repository
	d Dirs
}

func NewService(r Repository, d Dirs) *Service {
	return &Service{r: r, d: d}
}

// Get は保存した設定を返す。
func (s *Service) Get(ctx context.Context) (settings.Settings, error) {
	return s.r.Load(ctx)
}

// SaveLocations はワークスペースの置き場所を作ってから、置き場所だけを変えて保存する。
func (s *Service) SaveLocations(ctx context.Context, l settings.Locations) error {
	st, err := s.r.Load(ctx)
	if err != nil {
		return err
	}
	if err := s.d.EnsureDir(ctx, l.WorkspaceRoot); err != nil {
		return err
	}
	st.Locations = l
	return s.r.Save(ctx, st)
}
