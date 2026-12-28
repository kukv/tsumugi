import { useEffect, useRef, useState } from "react";
import type { WorkspaceView } from "../../api/client";
import { storageKey } from "../../app/machines";
import { nextDone, type TaskActivity, taskActivity } from "./taskStatus";

const key = "tsumugi.doneTasks";

function load(machine: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey(key, machine)) ?? "[]");
    return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
  } catch {
    // 壊れているか、localStorage を使えない
    return [];
  }
}

function save(machine: string, done: string[]) {
  try {
    localStorage.setItem(storageKey(key, machine), JSON.stringify(done));
  } catch {
    // 保存できなくても、起動しているあいだは state で動く
  }
}

// workspaces はまだ読めていなければ undefined(そのあいだは、覚えているものを消さない)
type Tree = { machine: string; workspaces: WorkspaceView[] | undefined };

// 完了(作業が終わり、まだ見ていない)のタスクの ID を、PC ごとに覚える。アプリを開き直しても残す。
// 見ていない PC で終わったものも落とさないよう、全部の PC を渡す。viewing は今まさに会話を見ているタスク。
// 返すのは、PC の ID から ID の列を引く関数
export function useDoneTasks(
  trees: Tree[],
  viewing: { machine: string; taskId: string } | null,
): (machine: string) => string[] {
  const [done, setDone] = useState<Record<string, string[]>>({});
  const activities = useRef(new Map<string, ReadonlyMap<string, TaskActivity>>());
  useEffect(() => {
    for (const [machine, ids] of Object.entries(done)) save(machine, ids);
  }, [done]);

  useEffect(() => {
    for (const { machine, workspaces } of trees) {
      if (!workspaces) continue;
      const tasks = workspaces.flatMap((w) => w.tasks);
      const before = activities.current.get(machine) ?? new Map<string, TaskActivity>();
      activities.current.set(machine, new Map(tasks.map((t) => [t.id, taskActivity(t)])));
      const viewingTaskId = viewing?.machine === machine ? viewing.taskId : null;
      setDone((all) => {
        const prev = all[machine] ?? load(machine);
        const next = nextDone(prev, before, tasks, viewingTaskId);
        const same = next.length === prev.length && next.every((id, i) => id === prev[i]);
        return same && all[machine] ? all : { ...all, [machine]: next };
      });
    }
  }, [trees, viewing?.machine, viewing?.taskId]);

  return (machine) => done[machine] ?? load(machine);
}
