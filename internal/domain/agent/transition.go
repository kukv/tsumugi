package agent

import "github.com/kukv/tsumugi/internal/domain/timeline"

// Next は記録が 1 件届いたあとの状態を返す。動いていない状態(stopped、terminal)は変えない。
// pending は、この記録のあとも返事待ちの確認が残っているか。残っていれば、working や idle にせずに waiting にする
// (件数に入っている確認があるのに、返事待ちの印が消えないようにするため)。
func (s Status) Next(k timeline.Kind, pending bool) Status {
	if !s.IsRunning() {
		return s
	}
	switch {
	case k.IsMessage(), k.IsToolUse(), k.IsToolResult(), k.IsPermissionResolved():
		if pending {
			return StatusWaiting
		}
		return StatusWorking
	case k.IsPermission():
		return StatusWaiting
	case k.IsTurnEnd():
		if pending {
			return StatusWaiting
		}
		return StatusIdle
	}
	return s
}
