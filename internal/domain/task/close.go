package task

import (
	"fmt"
	"strings"

	"github.com/kukv/tsumugi/internal/domain"
	"github.com/kukv/tsumugi/internal/domain/workspace"
)

// RequireNoTasksIn は ws に属するタスクが残っていれば ErrConflict を返す。ワークスペースを閉じてよいかの判定に使う。
func RequireNoTasksIn(ws workspace.Name, ts []Task) error {
	var names []string
	for _, t := range ts {
		if t.Workspace == ws {
			names = append(names, t.Name.String())
		}
	}
	if len(names) == 0 {
		return nil
	}
	return fmt.Errorf("%w: タスクが残っています: %s", domain.ErrConflict, strings.Join(names, ", "))
}
