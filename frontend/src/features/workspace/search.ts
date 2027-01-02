import type { RemoteWorkspaceView, TaskView, WorkspaceView } from "../../api/client";
import { leadOf } from "./lastSeen";
import { groupSections, matches } from "./taskSections";

// つないだ相手の PC 1 台と、そのタスクの一覧
export type RemoteHits = { peerId: string; peerName: string; workspaces: RemoteWorkspaceView[] };

// 検索の 1 件。title は名前、place はその場所
export type SearchResult = { key: string; title: string; place: string } & (
  | { kind: "workspace"; workspace: string }
  | { kind: "group"; workspace: string; groupId: string }
  | { kind: "task"; task: TaskView }
  | { kind: "archived"; workspace: string; taskId: string }
  | { kind: "remote"; peerId: string; peerName: string; taskId: string; agentId: string | undefined }
);

// 名前の部分一致で、一覧と同じ順に並べる。ワークスペースやグループに当たっても、中のタスクは名前が当たるものだけ
export function search(workspaces: WorkspaceView[], remote: RemoteHits[], query: string): SearchResult[] {
  if (query.trim() === "") return [];
  const hit = (title: string) => matches(title, query);
  const local = workspaces.flatMap((w) => {
    const results: SearchResult[] = [];
    if (hit(w.title))
      results.push({ kind: "workspace", key: `ws:${w.name}`, title: w.title, place: "", workspace: w.name });
    for (const { id, title } of w.groups) {
      if (hit(title))
        results.push({ kind: "group", key: `group:${id}`, title, place: w.title, workspace: w.name, groupId: id });
    }
    for (const { group, tasks } of groupSections(w)) {
      const place = group ? `${w.title} / ${group.title}` : w.title;
      for (const task of tasks) {
        if (hit(task.title)) results.push({ kind: "task", key: `task:${task.id}`, title: task.title, place, task });
      }
    }
    for (const { id, title } of w.archivedTasks) {
      if (!hit(title)) continue;
      const place = `${w.title} / アーカイブ済み`;
      results.push({ kind: "archived", key: `archived:${id}`, title, place, workspace: w.name, taskId: id });
    }
    return results;
  });
  const peers = remote.flatMap(({ peerId, peerName, workspaces: list }) =>
    list
      .flatMap((w) => w.tasks)
      .filter((task) => hit(task.title))
      // ID は相手が決めるので重なりうる。key には並びの番号を添える
      .map((task, i): SearchResult => {
        const place = `相手の PC: ${peerName}`;
        const agentId = leadOf(task)?.id;
        const key = `remote:${peerId}:${task.id}:${i}`;
        return { kind: "remote", key, title: task.title, place, peerId, peerName, taskId: task.id, agentId };
      }),
  );
  return [...local, ...peers];
}
