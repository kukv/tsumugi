import { Archive, PenLine, UserPlus } from "lucide-react";
import type { ReactElement } from "react";
import type { TaskView } from "../../api/client";
import { Popover, PopoverItem, PopoverSeparator } from "../../ui/Popover";

// タスクのメニューの操作。見出しのメニューと、サイドバーの行のメニューで同じ
export type TaskActions = {
  onRename: (task: TaskView) => void;
  onAddAgent: (task: TaskView) => void;
  onClose: (task: TaskView) => void;
};

type Props = {
  task: TaskView;
  trigger: ReactElement;
  align?: "start" | "end";
} & TaskActions;

export function TaskMenu({ task, trigger, align, onRename, onAddAgent, onClose }: Props) {
  return (
    <Popover label={task.title} trigger={trigger} align={align} width={240}>
      <PopoverItem icon={PenLine} onSelect={() => onRename(task)}>
        名前を変える
      </PopoverItem>
      {/* オーケストレーターを付けられるのは、ソロのタスクだけ */}
      {task.solo && (
        <PopoverItem icon={UserPlus} onSelect={() => onAddAgent(task)}>
          エージェントを追加
        </PopoverItem>
      )}
      <PopoverSeparator />
      <PopoverItem icon={Archive} onSelect={() => onClose(task)}>
        タスクを閉じる
      </PopoverItem>
    </Popover>
  );
}
