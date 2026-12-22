import type { BlockerView, TaskView } from "../../api/client";
import { agentLabel } from "./agentStatus";

// ワークスペースを閉じるシートの 1 行。reasons が空なら閉じられる
export type CloseRow = { task: TaskView; reasons: string[]; closable: boolean };

// タスクごとの CheckClose の結果(まだ取れていなければ undefined)から、止める理由を並べる。
// CheckClose はターミナルで操作中かを見ないので、ツリーの状態でそれも止める理由に足す(CloseTask は ErrConflict で断る)
export function closeRows(tasks: TaskView[], blockers: Record<string, BlockerView[] | undefined>): CloseRow[] {
  return tasks.map((task) => {
    const found = blockers[task.id];
    if (found === undefined) return { task, reasons: ["調べています…"], closable: false };
    const reasons: string[] = [];
    for (const b of found) {
      if (b.uncommitted.length > 0) reasons.push(`${b.agent}: 未コミットの変更 ${b.uncommitted.length} ファイル`);
      if (b.unpushed > 0) reasons.push(`${b.agent}: 未 push のコミット ${b.unpushed}`);
    }
    for (const a of task.agents) {
      if (a.status === "terminal") reasons.push(`${agentLabel(a)} がターミナルで操作中`);
    }
    return { task, reasons, closable: reasons.length === 0 };
  });
}
