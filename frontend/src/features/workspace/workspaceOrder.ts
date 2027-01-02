import type { AgentView, TaskView, WorkspaceView } from "../../api/client";

const colorCount = 6;

// ⌘1〜⌘5 で移れる数
export const shortcutCount = 5;

// ワークスペースのアイコンの色の番号(--color-ws-0..5)を、名前の並びごとに返す。
// 名前から決めた色を基本にし、前の行と重なったら空いている次の色にする。6 個までは重ならない
export function workspaceColors(names: string[]): number[] {
  const used = new Set<number>();
  return names.map((name) => {
    let sum = 0;
    for (let i = 0; i < name.length; i++) sum += name.charCodeAt(i);
    let color = sum % colorCount;
    while (used.size < colorCount && used.has(color)) color = (color + 1) % colorCount;
    used.add(color);
    return color;
  });
}

// 返事待ちのメンバーの数。リード自身も数える
export function waitingCount(task: TaskView): number {
  return task.agents.filter((a) => a.status === "waiting").length;
}

export function workspaceWaiting(ws: WorkspaceView): number {
  return ws.tasks.reduce((sum, t) => sum + waitingCount(t), 0);
}

// 全ワークスペースの返事待ちのエージェント(リードも)。ツリーの順
export function waitingMembers(all: WorkspaceView[]): { workspace: WorkspaceView; task: TaskView; agent: AgentView }[] {
  return all.flatMap((w) =>
    w.tasks.flatMap((task) =>
      task.agents.filter((a) => a.status === "waiting").map((agent) => ({ workspace: w, task, agent })),
    ),
  );
}
