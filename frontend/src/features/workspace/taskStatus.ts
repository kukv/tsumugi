import type { AgentStatus, TaskView } from "../../api/client";

export type TaskActivity = "waiting" | "working" | "idle";

// タスクの状態。リードが待っていても、エージェントが動いていれば作業中
// 相手の PC のタスクにも使うので、状態だけを受ける
export function taskActivity(task: { agents: { status: AgentStatus | "unknown" }[] }): TaskActivity {
  const statuses = task.agents.map((a) => a.status);
  if (statuses.includes("waiting")) return "waiting";
  return statuses.some((s) => s === "working" || s === "starting") ? "working" : "idle";
}

// 完了(作業が終わり、まだ見ていない)のタスクの ID を、今の一覧から決め直す。
// before は直前に見たタスクごとの状態、viewingTaskId は今まさに会話を見ているタスク
export function nextDone(
  done: string[],
  before: ReadonlyMap<string, TaskActivity>,
  tasks: TaskView[],
  viewingTaskId: string | null,
): string[] {
  return tasks
    .filter((t) => {
      if (t.id === viewingTaskId || taskActivity(t) !== "idle") return false;
      return done.includes(t.id) || (before.get(t.id) ?? "idle") !== "idle";
    })
    .map((t) => t.id);
}
