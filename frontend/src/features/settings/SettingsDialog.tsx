import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { Spinner } from "../../ui/Spinner";
import { TextField } from "../../ui/TextField";

// Go の settings.DefaultTerminalCommand と同じ値。Api に既定を返すものが無いので写して持つ
const defaultTerminalCommand = "open -a Terminal {script}";

type Props = { open: boolean; onOpenChange: (open: boolean) => void };

// 設定(ターミナルを開くコマンド)。{script} を含むかは Go が判定し、エラーは欄の下に出す
export function SettingsDialog({ open, onOpenChange }: Props) {
  // 閉じている間は描かず、開くたびに保存されている値から始める
  return open ? <SettingsContent onOpenChange={onOpenChange} /> : null;
}

function SettingsContent({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const formId = useId();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.settings() });
  // 書き換えるまでは null で、保存されている値を出す
  const [edited, setEdited] = useState<string | null>(null);
  const command = edited ?? settings.data?.terminalCommand ?? "";
  const save = useMutation({
    mutationFn: () => api.saveSettings({ terminalCommand: command }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      onOpenChange(false);
    },
  });
  const change = (value: string) => {
    setEdited(value);
    if (save.isError) save.reset();
  };

  let body;
  if (settings.isPending) {
    body = (
      <div className="flex justify-center p-6 text-ink-sub">
        <Spinner />
      </div>
    );
  } else if (settings.isError) {
    body = (
      <ErrorState
        message={errorMessage(settings.error)}
        onRetry={() => void settings.refetch()}
        retrying={settings.isFetching}
      />
    );
  } else {
    body = (
      <form
        id={formId}
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!save.isPending) save.mutate();
        }}
      >
        <TextField
          label="ターミナルを開くコマンド"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          value={command}
          hint="{script} が、実行するスクリプトのパスに置き換わります"
          error={save.isError ? errorMessage(save.error) : undefined}
          onChange={(e) => change(e.target.value)}
        />
        <div>
          <Button variant="ghost" size="sm" onClick={() => change(defaultTerminalCommand)}>
            既定に戻す
          </Button>
        </div>
      </form>
    );
  }
  // 読み込み中も読み込み後も同じ Dialog のまま中身だけを替える(付け直すとフォーカスが飛ぶ)
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="設定"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={!settings.isSuccess} loading={save.isPending}>
            保存
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}
