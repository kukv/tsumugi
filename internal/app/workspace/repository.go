// Package workspace はワークスペースのユースケースと、その保存先の interface を定義する。
package workspace

import (
	"context"

	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// Repository はワークスペースの保存先。実装は infra/filestore に置く。
type Repository interface {
	List(ctx context.Context) ([]workspace.Workspace, error)
	// Find は name のワークスペースを返す。なければ domain.ErrNotFound。
	Find(ctx context.Context, name workspace.Name) (workspace.Workspace, error)
	Save(ctx context.Context, w workspace.Workspace) error
	// Delete は name のワークスペースの記録を消す。なければ domain.ErrNotFound。
	Delete(ctx context.Context, name workspace.Name) error
	// Imported は初回の取り込みが済んでいるかを返す。
	Imported(ctx context.Context) (bool, error)
	MarkImported(ctx context.Context) error
}
