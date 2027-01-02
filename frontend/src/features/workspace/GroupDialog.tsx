import { useId, useState } from "react";
import { errorMessage, type GroupView, type WorkspaceView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { TextField } from "../../ui/TextField";
import { useSaveGroup } from "./useWorkspaceActions";

type Props = {
  workspace: WorkspaceView;
  // 名前を変えるグループ。無ければ作る
  group?: GroupView;
  onOpenChange: (open: boolean) => void;
  // 保存してツリーを取り直した後
  onSaved?: (groupId: string) => void;
};

// 欄が出たときに 1 回だけ、中身を全部選ぶ
const selectAll = (field: HTMLInputElement | null) => field?.select();

// グループの作成と名前の変更。名前の形と重なりはバックエンドが判定し、エラーは欄の下に出す
export function GroupDialog({ workspace, group, onOpenChange, onSaved }: Props) {
  const formId = useId();
  const [title, setTitle] = useState(group?.title ?? "");
  const save = useSaveGroup(workspace.name, (id) => {
    onOpenChange(false);
    onSaved?.(id);
  });
  const next = title.trim();
  const submit = () => {
    if (next === "" || save.isPending) return;
    if (next === group?.title) onOpenChange(false);
    else save.mutate({ groupId: group?.id, title: next });
  };
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={group ? "グループの名前を変更" : "新しいグループ"}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={next === ""} loading={save.isPending}>
            {group ? "変更" : "作成"}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <TextField
          ref={group ? selectAll : undefined}
          label="名前"
          data-autofocus
          autoComplete="off"
          value={title}
          maxLength={100}
          error={save.isError ? errorMessage(save.error) : undefined}
          onChange={(e) => {
            setTitle(e.target.value);
            if (save.isError) save.reset();
          }}
        />
      </form>
    </Dialog>
  );
}
