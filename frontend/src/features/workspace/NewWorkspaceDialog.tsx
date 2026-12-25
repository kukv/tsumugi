import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { TextField } from "../../ui/TextField";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 作り終えた後(ツリーを取り直してから)
  onCreated: (name: string) => void;
};

// ワークスペースを作る。名前の形はバックエンドが判定し、エラーは欄の下に出す
export function NewWorkspaceDialog(props: Props) {
  // 閉じている間は描かず、開くたびに入力を空にする
  return props.open ? <NewWorkspaceForm {...props} /> : null;
}

function NewWorkspaceForm({ onOpenChange, onCreated }: Props) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const formId = useId();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: (created: string) => api.createWorkspace(created),
    onSuccess: async (_, created) => {
      await queryClient.invalidateQueries({ queryKey: ["tree"] });
      onOpenChange(false);
      onCreated(created);
    },
  });
  const ready = name.trim() !== "";
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="新しいワークスペース"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={!ready} loading={create.isPending}>
            作る
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !create.isPending) create.mutate(name.trim());
        }}
      >
        <TextField
          label="名前"
          data-autofocus
          autoComplete="off"
          value={name}
          error={create.isError ? errorMessage(create.error) : undefined}
          onChange={(e) => {
            setName(e.target.value);
            if (create.isError) create.reset();
          }}
        />
      </form>
    </Dialog>
  );
}
