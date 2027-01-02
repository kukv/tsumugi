import { Archive, FilePen, FolderPlus, Pencil, Plus, Settings } from "lucide-react";
import type { ReactElement } from "react";
import type { WorkspaceView } from "../../api/client";
import type { DialogTarget } from "../../app/useShellDialog";
import { Popover, PopoverItem, PopoverSeparator } from "../../ui/Popover";

type Props = {
  workspace: WorkspaceView;
  trigger: ReactElement;
  onNewTask: () => void;
  onOpenDialog: (target: DialogTarget) => void;
  onOpenSettings: (name: string) => void;
};

// ワークスペースの行のメニュー
export function WorkspaceRowMenu({ workspace, trigger, onNewTask, onOpenDialog, onOpenSettings }: Props) {
  const { name, title } = workspace;
  return (
    <Popover label={title} trigger={trigger} width={240}>
      <PopoverItem icon={Plus} onSelect={onNewTask}>
        新しいタスク
      </PopoverItem>
      <PopoverItem icon={FolderPlus} onSelect={() => onOpenDialog({ kind: "newGroup", workspace: name })}>
        新しいグループ
      </PopoverItem>
      <PopoverSeparator />
      <PopoverItem icon={Pencil} onSelect={() => onOpenDialog({ kind: "renameWorkspace", name })}>
        名前を変更
      </PopoverItem>
      <PopoverItem icon={FilePen} onSelect={() => onOpenDialog({ kind: "editPolicy", name })}>
        方針を編集
      </PopoverItem>
      <PopoverItem icon={Settings} onSelect={() => onOpenSettings(name)}>
        ワークスペースの設定
      </PopoverItem>
      <PopoverSeparator />
      <PopoverItem icon={Archive} onSelect={() => onOpenDialog({ kind: "closeWorkspace", name })}>
        {title} を削除
      </PopoverItem>
    </Popover>
  );
}
