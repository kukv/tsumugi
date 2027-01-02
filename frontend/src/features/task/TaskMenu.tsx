import { Archive, Check, Folder, FolderInput, FolderPlus, PenLine, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import type { GroupView, TaskView } from "../../api/client";
import { Popover, PopoverExpand, PopoverItem, PopoverSeparator } from "../../ui/Popover";

// タスクのメニューの操作。見出しのメニューと、サイドバーの行のメニューで同じ
export type TaskActions = {
  onRename: (task: TaskView) => void;
  onArchive: (task: TaskView) => void;
  onClose: (task: TaskView) => void;
  // groupId が "" なら未分類へ
  onMove: (task: TaskView, groupId: string) => void;
  // グループを作って、そこへ移す
  onNewGroup: (task: TaskView) => void;
  // 移し先の一覧。name はワークスペースの作ったときの名前
  groupsOf: (workspace: string) => GroupView[];
};

type Props = {
  task: TaskView;
  trigger: ReactElement;
  align?: "start" | "end";
} & TaskActions;

export function TaskMenu({ task, trigger, align, onRename, onArchive, onClose, onMove, onNewGroup, groupsOf }: Props) {
  const groups = groupsOf(task.workspace);
  // 無いグループを指していれば、未分類
  const now = groups.some((g) => g.id === task.groupId) ? task.groupId : "";
  return (
    <Popover label={task.title} trigger={trigger} align={align} width={240}>
      <PopoverItem icon={PenLine} onSelect={() => onRename(task)}>
        名前を変更
      </PopoverItem>
      <PopoverExpand icon={FolderInput} label="グループへ移動">
        {[...groups, { id: "", title: "未分類" }].map((g) => (
          <PopoverItem
            key={g.id}
            icon={g.id === now ? Check : Folder}
            pressed={g.id === now}
            onSelect={() => {
              if (g.id !== now) onMove(task, g.id);
            }}
          >
            {g.title}
          </PopoverItem>
        ))}
        <PopoverItem icon={FolderPlus} onSelect={() => onNewGroup(task)}>
          新しいグループ
        </PopoverItem>
      </PopoverExpand>
      <PopoverSeparator />
      <PopoverItem icon={Archive} onSelect={() => onArchive(task)}>
        アーカイブ
      </PopoverItem>
      <PopoverItem icon={Trash2} onSelect={() => onClose(task)}>
        タスクを削除
      </PopoverItem>
    </Popover>
  );
}
