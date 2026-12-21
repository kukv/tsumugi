import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { TextField } from "../../ui/TextField";

type Props = { open: boolean; onOpenChange: (open: boolean) => void };

// ワークスペースを作る。名前の形は Go が判定し、エラーは欄の下に出す
export function NewWorkspaceDialog(props: Props) {
  // 閉じている間は描かず、開くたびに入力を空にする
  return props.open ? <NewWorkspaceForm {...props} /> : null;
}

function NewWorkspaceForm({ onOpenChange }: Props) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const formId = useId();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => api.createWorkspace(name.trim()),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["tree"] });
      onOpenChange(false);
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
          if (ready && !create.isPending) create.mutate();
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
