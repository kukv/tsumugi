// エージェントの状態の移り変わり(Go の internal/domain/agent/transition.go に当たる)。
import * as timeline from "../timeline/timeline";
import { isRunning, type Status, statusIdle, statusWaiting, statusWorking } from "./agent";

// 記録が 1 件届いたあとの状態を返す。動いていない状態(stopped)は変えない。
// pending は、この記録のあとも返事待ちの確認が残っているか。残っていれば、working や idle にせずに waiting にする
// (件数に入っている確認があるのに、返事待ちの印が消えないようにするため)。
export function next(s: Status, k: timeline.Kind, pending: boolean): Status {
  if (!isRunning(s)) return s;
  if (timeline.isMessage(k) || timeline.isToolUse(k) || timeline.isToolResult(k) || timeline.isPermissionResolved(k)) {
    return pending ? statusWaiting : statusWorking;
  }
  if (timeline.isPermission(k)) return statusWaiting;
  if (timeline.isTurnEnd(k)) return pending ? statusWaiting : statusIdle;
  return s;
}
