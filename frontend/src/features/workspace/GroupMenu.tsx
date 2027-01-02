import { FolderMinus, Pencil, Plus } from "lucide-react";
import type { ReactElement } from "react";
import type { GroupView } from "../../api/client";
import { Popover, PopoverItem } from "../../ui/Popover";

type Props = {
  group: GroupView;
  trigger: ReactElement;
  onNewTask: () => void;
  onRename: () => void;
  onRemove: () => void;
};

// グループの行のメニュー。解除してもタスクは消えない
export function GroupMenu({ group, trigger, onNewTask, onRename, onRemove }: Props) {
  return (
    <Popover label={group.title} trigger={trigger} width={240}>
      <PopoverItem icon={Plus} onSelect={onNewTask}>
        新しいタスク
      </PopoverItem>
      <PopoverItem icon={Pencil} onSelect={onRename}>
        名前を変更
      </PopoverItem>
      <PopoverItem icon={FolderMinus} onSelect={onRemove}>
        グループを解除
      </PopoverItem>
    </Popover>
  );
}
