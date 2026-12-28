// エージェントの状態の移り変わり。
import type * as timeline from "../timeline/timeline";
import { isRunning, type Status } from "./agent";

// 記録が 1 件届いたあとの状態を返す。動いていない状態(stopped)は変えない。
// pending は、この記録のあとも返事待ちの確認が残っているか。残っていれば、working や idle にせずに waiting にする
// (件数に入っている確認があるのに、返事待ちの印が消えないようにするため)。
export function next(s: Status, k: timeline.Kind, pending: boolean): Status {
  if (!isRunning(s)) return s;
  switch (k) {
    case "message":
    case "tool_use":
    case "tool_result":
    case "permission_resolved":
      return pending ? "waiting" : "working";
    case "permission_request":
      return "waiting";
    case "turn_end":
      return pending ? "waiting" : "idle";
    case "session":
    case "error":
    case "rewrite":
    case "notice_sent":
    case "compacted":
    case "cleared":
    case "session_lost":
      return s;
    default:
      return k satisfies never;
  }
}
