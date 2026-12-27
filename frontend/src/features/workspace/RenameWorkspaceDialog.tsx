import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorMessage, type WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { TextField } from "../../ui/TextField";

type Props = {
  // null なら閉じている
  workspace: WorkspaceView | null;
  onOpenChange: (open: boolean) => void;
};

// 欄が出たときに 1 回だけ、中身を全部選ぶ(ダイアログの中身は後から描かれるので、effect では早い)
const selectAll = (field: HTMLInputElement | null) => field?.select();

// ワークスペースの表示名を変える。名前の形と重なりはバックエンドが判定し、エラーは欄の下に出す
export function RenameWorkspaceDialog({ workspace, onOpenChange }: Props) {
  // 閉じている間は描かず、開くたびに今の名前から始める
  return workspace ? (
    <RenameWorkspaceForm key={workspace.name} workspace={workspace} onOpenChange={onOpenChange} />
  ) : null;
}

function RenameWorkspaceForm({ workspace, onOpenChange }: Props & { workspace: WorkspaceView }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const formId = useId();
  const [title, setTitle] = useState(workspace.title);
  const rename = useMutation({
    mutationFn: (next: string) => api.renameWorkspace(workspace.name, next),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["tree"] });
      onOpenChange(false);
    },
  });
  const next = title.trim();
  const submit = () => {
    if (next === "" || rename.isPending) return;
    if (next === workspace.title) onOpenChange(false);
    else rename.mutate(next);
  };
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="ワークスペースの名前を変更"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={next === ""} loading={rename.isPending}>
            変更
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
          ref={selectAll}
          label="名前"
          data-autofocus
          autoComplete="off"
          value={title}
          hint={`フォルダの名前は変わりません: ${workspace.dir}`}
          error={rename.isError ? errorMessage(rename.error) : undefined}
          onChange={(e) => {
            setTitle(e.target.value);
            if (rename.isError) rename.reset();
          }}
        />
      </form>
    </Dialog>
  );
}
