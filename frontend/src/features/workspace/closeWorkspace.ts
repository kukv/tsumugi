import type { BlockerView, TaskView } from "../../api/client";
import { submoduleWarning } from "../task/closeCheck";

// ワークスペースを閉じるシートの 1 行。reasons が空なら閉じられる。notes は閉じるのを止めない注意
export type CloseRow = { task: TaskView; reasons: string[]; notes: string[]; closable: boolean };

// タスクごとの CheckClose の結果(まだ取れていなければ undefined)から、止める理由を並べる
export function closeRows(tasks: TaskView[], blockers: Record<string, BlockerView[] | undefined>): CloseRow[] {
  return tasks.map((task) => {
    const found = blockers[task.id];
    if (found === undefined) return { task, reasons: ["確認中"], notes: [], closable: false };
    const reasons: string[] = [];
    for (const b of found) {
      if (b.uncommitted.length > 0) reasons.push(`${b.agent}: 未コミットの変更 ${b.uncommitted.length} ファイル`);
      if (b.unpushed > 0) reasons.push(`${b.agent}: 未 push のコミット ${b.unpushed}`);
    }
    const notes = found.filter((b) => b.submodules).map((b) => `${b.agent}: ${submoduleWarning}`);
    return { task, reasons, notes, closable: reasons.length === 0 };
  });
}
