import type { AgentView, TaskView } from "../api/client";
import { RemoteDialog } from "../features/remote/RemoteDialog";
import { ArchiveTaskDialog } from "../features/task/ArchiveTaskDialog";
import { CloseAgentDialog } from "../features/task/CloseAgentDialog";
import { CloseTaskDialog } from "../features/task/CloseTaskDialog";
import { DeleteAgentsDialog } from "../features/task/DeleteAgentsDialog";
import { NewTaskDialog } from "../features/task/NewTaskDialog";
import { CloseWorkspaceSheet } from "../features/workspace/CloseWorkspaceSheet";
import { GroupDialog } from "../features/workspace/GroupDialog";
import { NewWorkspaceDialog } from "../features/workspace/NewWorkspaceDialog";
import { PolicyDialog } from "../features/workspace/PolicyDialog";
import { RenameWorkspaceDialog } from "../features/workspace/RenameWorkspaceDialog";
import type { OpenDialog } from "./useShellDialog";

type Props = {
  dialog: OpenDialog | null;
  onClose: () => void;
  onTaskCreated: (task: TaskView) => void;
  // ワークスペースを削除するシートから、止まるタスクを開く
  onOpenTask: (task: TaskView) => void;
  onArchiveTask: (task: TaskView) => void;
  onCloseAgent: (agent: AgentView) => void;
  onWorkspaceCreated: (name: string) => void;
  onWorkspaceClosed: (name: string) => void;
  onMoveTask: (taskId: string, groupId: string) => void;
};

// 開いているダイアログを描く
export function ShellDialogs({
  dialog,
  onClose,
  onTaskCreated,
  onOpenTask,
  onArchiveTask,
  onCloseAgent,
  onWorkspaceCreated,
  onWorkspaceClosed,
  onMoveTask,
}: Props) {
  if (!dialog) return null;
  const onOpenChange = (open: boolean) => {
    if (!open) onClose();
  };
  switch (dialog.kind) {
    case "newTask":
      return (
        <NewTaskDialog
          open
          onOpenChange={onOpenChange}
          workspaces={dialog.workspaces}
          workspace={dialog.workspace.name}
          groupId={dialog.groupId}
          onCreated={onTaskCreated}
        />
      );
    case "newGroup": {
      const { workspace, taskId } = dialog;
      return (
        <GroupDialog
          workspace={workspace}
          onOpenChange={onOpenChange}
          onSaved={(groupId) => {
            if (taskId !== undefined) onMoveTask(taskId, groupId);
          }}
        />
      );
    }
    case "renameGroup":
      return <GroupDialog workspace={dialog.workspace} group={dialog.group} onOpenChange={onOpenChange} />;
    case "newWorkspace":
      return <NewWorkspaceDialog open onOpenChange={onOpenChange} onCreated={onWorkspaceCreated} />;
    case "remote":
      return <RemoteDialog onOpenChange={onOpenChange} />;
    case "closeTask":
      return <CloseTaskDialog task={dialog.task} onOpenChange={onOpenChange} />;
    case "archiveTask":
      return (
        <ArchiveTaskDialog
          task={dialog.task}
          onOpenChange={onOpenChange}
          onArchive={(task) => {
            onClose();
            onArchiveTask(task);
          }}
        />
      );
    case "closeAgent":
      return (
        <CloseAgentDialog
          agent={dialog.agent}
          onOpenChange={onOpenChange}
          onCloseAgent={(agent) => {
            onClose();
            onCloseAgent(agent);
          }}
        />
      );
    case "deleteAgents":
      return <DeleteAgentsDialog agents={dialog.agents} onOpenChange={onOpenChange} />;
    case "closeWorkspace":
      return (
        <CloseWorkspaceSheet
          workspace={dialog.workspace}
          onOpenChange={onOpenChange}
          onOpenTask={onOpenTask}
          onClosed={(name) => {
            onClose();
            onWorkspaceClosed(name);
          }}
        />
      );
    case "renameWorkspace":
      return <RenameWorkspaceDialog workspace={dialog.workspace} onOpenChange={onOpenChange} />;
    case "editPolicy":
      return <PolicyDialog workspace={dialog.workspace} onClose={onClose} />;
    default:
      dialog satisfies never;
      return null;
  }
}
