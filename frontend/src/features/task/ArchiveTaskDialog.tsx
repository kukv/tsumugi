import type { TaskView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";

type Props = {
  // アーカイブするタスク。null なら出さない
  task: TaskView | null;
  onOpenChange: (open: boolean) => void;
  onArchive: (task: TaskView) => void;
};

// 動いているエージェントが止まることを、アーカイブの前に確かめる
export function ArchiveTaskDialog({ task, onOpenChange, onArchive }: Props) {
  if (!task) return null;
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="タスクをアーカイブ"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button variant="primary" onClick={() => onArchive(task)}>
            アーカイブ
          </Button>
        </>
      }
    >
      <p className="m-0">{task.title} には動いているエージェントがいます。アーカイブすると停止します。</p>
    </Dialog>
  );
}
