package agent

import "github.com/kukv/tsumugi/internal/domain/timeline"

// Next は記録が 1 件届いたあとの状態を返す。動いていない状態(stopped、terminal)は変えない。
func (s Status) Next(k timeline.Kind) Status {
	if !s.IsRunning() {
		return s
	}
	switch {
	case k.IsMessage(), k.IsToolUse(), k.IsToolResult(), k.IsPermissionResolved():
		return StatusWorking
	case k.IsPermission():
		return StatusWaiting
	case k.IsTurnEnd():
		return StatusIdle
	}
	return s
}
