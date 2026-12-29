import { useCallback, useState } from "react";
import type { AgentView, MachineView, TaskView, WorkspaceView } from "../api/client";
import type { MachineWorkspaces } from "../features/workspace/useTree";

// 開くダイアログ。対象は ID か名前で持ち、描くたびにツリーから引く
export type DialogTarget =
  | { kind: "newTask" | "newWorkspace" | "settings" }
  | { kind: "closeTask" | "archiveTask"; taskId: string }
  | { kind: "closeAgent"; agentId: string }
  | { kind: "closeWorkspace" | "renameWorkspace" | "editPolicy"; name: string };

// 開いたときの PC と、そのとき選んでいたワークスペース。開いているあいだに別の PC へ移っても、対象は変わらない
type Opened = { target: DialogTarget; machine: string; workspace: string | null };

// 開いているダイアログと、その対象
export type OpenDialog =
  | { kind: "newWorkspace" | "settings" }
  | { kind: "closeTask" | "archiveTask"; task: TaskView }
  | { kind: "closeAgent"; agent: AgentView }
  | { kind: "newTask" | "closeWorkspace" | "renameWorkspace" | "editPolicy"; workspace: WorkspaceView };

// 対象を引く。もうツリーに無ければ null
function resolve({ target, workspace }: Opened, workspaces: WorkspaceView[]): OpenDialog | null {
  switch (target.kind) {
    case "newWorkspace":
    case "settings":
      return { kind: target.kind };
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
    case "newTask":
    case "closeWorkspace":
    case "renameWorkspace":
    case "editPolicy": {
      const name = "name" in target ? target.name : workspace;
      const found = workspaces.find((w) => w.name === name);
      return found ? { kind: target.kind, workspace: found } : null;
    }
    default:
      target satisfies never;
      return null;
  }
}

// シェルのダイアログ。同時に開くのは 1 つだけ。machine と workspace は、いま見ているもの
export function useShellDialog(machines: MachineWorkspaces[], machine: MachineView, workspace: WorkspaceView | null) {
  const [opened, setOpened] = useState<Opened | null>(null);
  // このとき開いていたものだけを閉じる。処理の途中で閉じて別のダイアログを開いても、遅れて終わった処理がそちらを閉じない
  const close = useCallback(() => setOpened((now) => (now === opened ? null : now)), [opened]);
  const owner = opened && machines.find((m) => m.machine.id === opened.machine);
  return {
    dialog: opened && owner ? resolve(opened, owner.workspaces) : null,
    // ダイアログの対象のある PC
    dialogMachine: owner?.machine ?? machine,
    openDialog: (target: DialogTarget) =>
      setOpened({ target, machine: machine.id, workspace: workspace?.name ?? null }),
    closeDialog: close,
  };
}
