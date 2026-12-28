// ワークスペースを閉じてよいかの判定。
import { ConflictError, ValidationError } from "../errors";
import type * as workspace from "../workspace/workspace";
import type { Task } from "./task";
import { parseTitle } from "./title";

// 保存データが壊れていて読めないタスク。読み取れた文字列だけを、確かめずに持つ。
export type Unreadable = {
  readonly workspace: string | undefined;
  // 作ったときの名前。
  readonly name: string | undefined;
  readonly title: string | undefined;
  readonly dir: string | undefined;
  readonly reason: string; // 読めない理由(ログに出す)
};

// 画面に見せる名前。表示名が無いか使えなければ、作ったときの名前。どちらも無ければ undefined。
export function unreadableName(u: Unreadable): string | undefined {
  try {
    return (parseTitle(u.title ?? "") ?? u.name)?.toString();
  } catch (e) {
    if (e instanceof ValidationError) return u.name;
    throw e;
  }
}

// ws に属するタスク(読めないタスクを含む)が残っていれば ConflictError を投げる。ワークスペースを閉じてよいかの判定に使う。
export function requireNoTasksIn(ws: workspace.Name, ts: readonly Task[], broken: readonly Unreadable[]): void {
  const names = [
    ...ts.filter((t) => t.workspace.equals(ws)).map((t) => t.name.toString()),
    ...broken.filter((u) => u.workspace === ws.toString()).map(unreadableLabel),
  ];
  if (names.length === 0) return;
  throw new ConflictError(`タスクが残っています: ${names.join(", ")}`);
}

function unreadableLabel(u: Unreadable): string {
  const name = unreadableName(u);
  return name === undefined ? "読み込めないタスク" : `読み込めないタスク『${name}』`;
}
