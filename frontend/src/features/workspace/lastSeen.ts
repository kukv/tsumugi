import type { AgentView, TaskView, WorkspaceView } from "../../api/client";

// 最後に見ていたもの。タスクとエージェントはワークスペースごとに覚え、切り替えたらそこへ戻る
export type LastSeen = {
  workspace: string | null;
  tasks: Record<string, { taskId: string; agentId: string | null }>;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isSeenTask(v: unknown): v is LastSeen["tasks"][string] {
  return isRecord(v) && typeof v.taskId === "string" && (v.agentId === null || typeof v.agentId === "string");
}

// 保存した文字列を読む。読めない部分は捨てる(起動を止めない)
export function parseLastSeen(raw: string | null): LastSeen {
  let value: unknown = null;
  try {
    value = JSON.parse(raw ?? "null");
  } catch {
    // 壊れている。何も覚えていないものとして扱う
  }
  if (!isRecord(value)) return { workspace: null, tasks: {} };
  const tasks = Object.entries(isRecord(value.tasks) ? value.tasks : {}).filter(
    (entry): entry is [string, LastSeen["tasks"][string]] => isSeenTask(entry[1]),
  );
  return {
    workspace: typeof value.workspace === "string" ? value.workspace : null,
    tasks: Object.fromEntries(tasks),
  };
}

// タスクを開いたときに会話する相手。リードがいればリード、いなければ先頭のエージェント
// 相手の PC のタスクにも使う
export function leadOf<A extends Pick<AgentView, "role">>(task: { agents: A[] }): A | null {
  return task.agents.find((a) => a.role === "lead") ?? task.agents[0] ?? null;
}

// 覚えているものを今のツリーから引く。もう無いものは先頭で代える
export function resolveSeen(
  all: WorkspaceView[],
  seen: LastSeen,
): { workspace: WorkspaceView | null; task: TaskView | null; agent: AgentView | null } {
  const workspace = all.find((w) => w.name === seen.workspace) ?? all[0] ?? null;
  if (!workspace) return { workspace: null, task: null, agent: null };
  const last = seen.tasks[workspace.name];
  const task = workspace.tasks.find((t) => t.id === last?.taskId) ?? workspace.tasks[0] ?? null;
  if (!task) return { workspace, task: null, agent: null };
  return { workspace, task, agent: task.agents.find((a) => a.id === last?.agentId) ?? leadOf(task) };
}
