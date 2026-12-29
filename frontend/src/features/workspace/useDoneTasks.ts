import { useEffect, useRef, useState } from "react";
import type { WorkspaceView } from "../../api/client";
import { nextDone, type TaskActivity, taskActivity } from "./taskStatus";

const key = "tsumugi.doneTasks";

function load(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
  } catch {
    // 壊れているか、localStorage を使えない
    return [];
  }
}

function save(done: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(done));
  } catch {
    // 保存できなくても、起動しているあいだは state で動く
  }
}

// 完了(作業が終わり、まだ見ていない)のタスクの ID。アプリを開き直しても残す。
// workspaces はまだ読めていなければ undefined(そのあいだは、覚えているものを消さない)
export function useDoneTasks(workspaces: WorkspaceView[] | undefined, viewingTaskId: string | null): string[] {
  const [done, setDone] = useState<string[]>(load);
  const activities = useRef<ReadonlyMap<string, TaskActivity>>(new Map());
  useEffect(() => save(done), [done]);

  useEffect(() => {
    if (!workspaces) return;
    const tasks = workspaces.flatMap((w) => w.tasks);
    const before = activities.current;
    activities.current = new Map(tasks.map((t) => [t.id, taskActivity(t)]));
    setDone((prev) => {
      const next = nextDone(prev, before, tasks, viewingTaskId);
      return next.length === prev.length && next.every((id, i) => id === prev[i]) ? prev : next;
    });
  }, [workspaces, viewingTaskId]);

  return done;
}
