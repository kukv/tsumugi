import { Archive, PenLine, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import type { TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Popover, PopoverItem, PopoverSeparator } from "../../ui/Popover";

// タスクのメニューの操作。見出しのメニューと、サイドバーの行のメニューで同じ
export type TaskActions = {
  onRename: (task: TaskView) => void;
  onArchive: (task: TaskView) => void;
  onClose: (task: TaskView) => void;
};

type Props = {
  task: TaskView;
  trigger: ReactElement;
  align?: "start" | "end";
} & TaskActions;

export function TaskMenu({ task, trigger, align, onRename, onArchive, onClose }: Props) {
  // つながっていない PC のタスクは変えられない
  const disabled = !useApp().online;
  return (
    <Popover label={task.title} trigger={trigger} align={align} width={240}>
      <PopoverItem icon={PenLine} disabled={disabled} onSelect={() => onRename(task)}>
        名前を変更
      </PopoverItem>
      <PopoverSeparator />
      <PopoverItem icon={Archive} disabled={disabled} onSelect={() => onArchive(task)}>
        アーカイブ
      </PopoverItem>
      <PopoverItem icon={Trash2} disabled={disabled} onSelect={() => onClose(task)}>
        タスクを削除
      </PopoverItem>
    </Popover>
  );
}
