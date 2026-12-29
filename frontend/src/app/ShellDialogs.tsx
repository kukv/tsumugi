import type { MachineView, TaskView } from "../api/client";
import { SettingsDialog } from "../features/settings/SettingsDialog";
import { ArchiveTaskDialog } from "../features/task/ArchiveTaskDialog";
import { CloseAgentDialog } from "../features/task/CloseAgentDialog";
import { CloseTaskDialog } from "../features/task/CloseTaskDialog";
import { NewTaskDialog } from "../features/task/NewTaskDialog";
import { useTaskActions } from "../features/task/useTaskActions";
import { CloseWorkspaceSheet } from "../features/workspace/CloseWorkspaceSheet";
import { NewWorkspaceDialog } from "../features/workspace/NewWorkspaceDialog";
import { PolicyDialog } from "../features/workspace/PolicyDialog";
import { RenameWorkspaceDialog } from "../features/workspace/RenameWorkspaceDialog";
import { MachineScope } from "./AppProviders";
import type { OpenDialog } from "./useShellDialog";

type Props = {
  dialog: OpenDialog | null;
  // ダイアログの対象のある PC
  machine: MachineView;
  // 触れる PC(新しいワークスペースを作る先)
  machines: MachineView[];
  onClose: () => void;
  onOpenTask: (machine: string, task: TaskView) => void;
  onWorkspaceCreated: (machine: string, name: string) => void;
  onWorkspaceClosed: (machine: string, name: string) => void;
};

// 開いているダイアログを描く。開いたあとに見ている PC が変わっても、対象のある PC に対して操作する
export function ShellDialogs(props: Props) {
  return (
    <MachineScope machine={props.machine}>
      <CurrentDialog {...props} />
    </MachineScope>
  );
}

function CurrentDialog({
  dialog,
  machine,
  machines,
  onClose,
  onOpenTask,
  onWorkspaceCreated,
  onWorkspaceClosed,
}: Props) {
  const { archive, closeAgent } = useTaskActions();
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
          workspace={dialog.workspace.name}
          workspaceTitle={dialog.workspace.title}
          onCreated={(task) => onOpenTask(machine.id, task)}
        />
      );
    case "newWorkspace":
      return <NewWorkspaceDialog open onOpenChange={onOpenChange} onCreated={onWorkspaceCreated} machines={machines} />;
    case "settings":
      return <SettingsDialog open onOpenChange={onOpenChange} />;
    case "closeTask":
      return <CloseTaskDialog task={dialog.task} onOpenChange={onOpenChange} />;
    case "archiveTask":
      return (
        <ArchiveTaskDialog
          task={dialog.task}
          onOpenChange={onOpenChange}
          onArchive={(task) => {
            onClose();
            archive.mutate(task.id);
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
            closeAgent.mutate(agent.id);
          }}
        />
      );
    case "closeWorkspace":
      return (
        <CloseWorkspaceSheet
          workspace={dialog.workspace}
          onOpenChange={onOpenChange}
          onOpenTask={(task) => onOpenTask(machine.id, task)}
          onClosed={(name) => {
            onClose();
            onWorkspaceClosed(machine.id, name);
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
