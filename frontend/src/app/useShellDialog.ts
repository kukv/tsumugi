import { useCallback, useState } from "react";
import type { AgentView, GroupView, TaskView, WorkspaceView } from "../api/client";

// 開くダイアログ。対象は ID か名前で持ち、描くたびにツリーから引く
export type DialogTarget =
  | { kind: "newWorkspace" | "remote" }
  // groupId は初めに選ぶグループ(未分類は "")
  | { kind: "newTask"; workspace: string; groupId: string }
  // taskId があれば、作ったグループへそのタスクを移す
  | { kind: "newGroup"; workspace: string; taskId?: string }
  | { kind: "renameGroup"; workspace: string; groupId: string }
  | { kind: "closeTask" | "archiveTask"; taskId: string }
  | { kind: "closeAgent"; agentId: string }
  | { kind: "deleteAgents"; agentIds: string[] }
  | { kind: "closeWorkspace" | "renameWorkspace" | "editPolicy"; name: string };

// 開いているダイアログと、その対象
export type OpenDialog =
  | { kind: "newWorkspace" | "remote" }
  | { kind: "closeTask" | "archiveTask"; task: TaskView }
  | { kind: "closeAgent"; agent: AgentView }
  | { kind: "deleteAgents"; agents: AgentView[] }
  | { kind: "newTask"; workspaces: WorkspaceView[]; workspace: WorkspaceView; groupId: string }
  | { kind: "newGroup"; workspace: WorkspaceView; taskId?: string }
  | { kind: "renameGroup"; workspace: WorkspaceView; group: GroupView }
  | { kind: "closeWorkspace" | "renameWorkspace" | "editPolicy"; workspace: WorkspaceView };

// 対象を引く。もうツリーに無ければ null。リモート接続のダイアログは、設定がオフなら null
function resolve(target: DialogTarget, workspaces: WorkspaceView[], remote: boolean): OpenDialog | null {
  switch (target.kind) {
    case "remote":
      return remote ? { kind: target.kind } : null;
    case "newWorkspace":
      return { kind: target.kind };
    case "newTask": {
      const workspace = workspaces.find((w) => w.name === target.workspace);
      return workspace ? { kind: target.kind, workspaces, workspace, groupId: target.groupId } : null;
    }
    case "newGroup": {
      const workspace = workspaces.find((w) => w.name === target.workspace);
      return workspace ? { kind: target.kind, workspace, taskId: target.taskId } : null;
    }
    case "renameGroup": {
      const workspace = workspaces.find((w) => w.name === target.workspace);
      const group = workspace?.groups.find((g) => g.id === target.groupId);
      return workspace && group ? { kind: target.kind, workspace, group } : null;
    }
    case "closeTask":
    case "archiveTask": {
      // 削除はアーカイブ済みのタスクにもできる
      const task = workspaces
        .flatMap((w) => (target.kind === "closeTask" ? [...w.tasks, ...w.archivedTasks] : w.tasks))
        .find((t) => t.id === target.taskId);
      return task ? { kind: target.kind, task } : null;
    }
    case "closeAgent": {
      const agent = workspaces
        .flatMap((w) => w.tasks)
        .flatMap((t) => t.agents)
        .find((a) => a.id === target.agentId);
      return agent ? { kind: target.kind, agent } : null;
    }
    case "deleteAgents": {
      // 確かめているあいだに再開したものは外す
      const agents = workspaces
        .flatMap((w) => w.tasks)
        .flatMap((t) => t.agents)
        .filter((a) => a.closed && target.agentIds.includes(a.id));
      return agents.length > 0 ? { kind: target.kind, agents } : null;
    }
    case "closeWorkspace":
    case "renameWorkspace":
    case "editPolicy": {
      const workspace = workspaces.find((w) => w.name === target.name);
      return workspace ? { kind: target.kind, workspace } : null;
    }
    default:
      target satisfies never;
      return null;
  }
}

// シェルのダイアログ。同時に開くのは 1 つだけ
export function useShellDialog(workspaces: WorkspaceView[], remote: boolean) {
  const [target, setTarget] = useState<DialogTarget | null>(null);
  // このとき開いていたものだけを閉じる。処理の途中で閉じて別のダイアログを開いても、遅れて終わった処理がそちらを閉じない
  const close = useCallback(() => setTarget((now) => (now === target ? null : now)), [target]);
  return { dialog: target && resolve(target, workspaces, remote), openDialog: setTarget, closeDialog: close };
}
