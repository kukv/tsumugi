import type { TaskView, WorkspaceView } from "../../api/client";

// ワークスペースのアイコンの色の番号(0〜5)。--color-ws-0..5 に対応する
export function workspaceColor(name: string): number {
  let sum = 0;
  for (let i = 0; i < name.length; i++) sum += name.charCodeAt(i);
  return sum % 6;
}

// 返事待ちのメンバーの数。オーケストレーター自身も数える
export function waitingCount(task: TaskView): number {
  return task.agents.filter((a) => a.status === "waiting").length;
}

export function workspaceWaiting(ws: WorkspaceView): number {
  return ws.tasks.reduce((sum, t) => sum + waitingCount(t), 0);
}

// recent にある順、残りはツリーの順。recent の知らない名前は無視する
export function orderWorkspaces(all: WorkspaceView[], recent: string[]): WorkspaceView[] {
  const byName = new Map(all.map((w) => [w.name, w]));
  const head: WorkspaceView[] = [];
  const seen = new Set<string>();
  for (const name of recent) {
    const w = byName.get(name);
    if (w && !seen.has(name)) {
      head.push(w);
      seen.add(name);
    }
  }
  return [...head, ...all.filter((w) => !seen.has(w.name))];
}

// アイコンに並べるワークスペース。返事待ちのあるものを先に確保し、残りの枠を最近の順で埋める
export function visibleWorkspaces(
  all: WorkspaceView[],
  recent: string[],
  limit = 5,
): { shown: WorkspaceView[]; overflow: boolean } {
  const ordered = orderWorkspaces(all, recent);
  const waiting = ordered.filter((w) => workspaceWaiting(w) > 0).slice(0, limit);
  const rest = ordered.filter((w) => !waiting.includes(w)).slice(0, limit - waiting.length);
  const keep = new Set([...waiting, ...rest]);
  return { shown: ordered.filter((w) => keep.has(w)), overflow: all.length > limit };
}
