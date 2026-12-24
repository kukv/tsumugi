// ワークスペースを閉じてよいかの判定(Go の internal/domain/task/close.go に当たる)。
import { ConflictError } from "../errors";
import type * as workspace from "../workspace/workspace";
import type { Task } from "./task";

// ws に属するタスクが残っていれば ConflictError を投げる。ワークスペースを閉じてよいかの判定に使う。
export function requireNoTasksIn(ws: workspace.Name, ts: readonly Task[]): void {
  const names = ts.filter((t) => t.workspace.equals(ws)).map((t) => t.name.toString());
  if (names.length === 0) return;
  throw new ConflictError(`タスクが残っています: ${names.join(", ")}`);
}
