package task

import (
	"context"
	"fmt"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/branch"
	"github.com/kukv/tsumugi/internal/domain/fspath"
)

// requireBranchFree は repoDirs のどの本体にも、ブランチ b がローカルにも origin にも無いことを確かめる。fetch はしない。
func (s *Service) requireBranchFree(ctx context.Context, b branch.Name, repoDirs []fspath.Abs) error {
	for _, dir := range repoDirs {
		exists, err := s.d.Git.BranchExists(ctx, dir, b)
		if err != nil {
			return err
		}
		if exists {
			return fmt.Errorf("%w: 同じ名前のブランチが %s にすでにあります: %s", domain.ErrConflict, dir, b)
		}
	}
	return nil
}
