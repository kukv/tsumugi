import { useState } from "react";
import type { DialogTarget } from "../../app/useShellDialog";
import { Button } from "../../ui/Button";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { SettingsForm } from "./SettingsForm";
import { useSetRemote, useSettings } from "./useSettings";

type Props = {
  onDirtyChange: (dirty: boolean) => void;
  onOpenDialog: (target: DialogTarget) => void;
};

export function RemotePage({ onDirtyChange, onOpenDialog }: Props) {
  const settings = useSettings();
  const save = useSetRemote();
  // 保存に失敗して取り直した値が入力と同じでも、もう一度保存できるようにする
  const [edited, setEdited] = useState<boolean | null>(null);
  const remote = edited ?? settings.data?.remote ?? false;
  return (
    <SettingsForm
      title="リモート接続"
      settings={settings}
      dirty={edited !== null}
      onDirtyChange={onDirtyChange}
      onSave={() => save.mutate(remote, { onSuccess: () => setEdited(null) })}
      pending={save.isPending}
      error={save.error}
    >
      <CheckboxGroup
        label="開発中の機能"
        options={[
          {
            value: "remote",
            label: "リモート接続",
            description:
              "別の PC の tsumugi とつなぐ機能です。オンにすると、サイドバーに「リモート接続」が出ます。オフにすると、すぐに切断します。オンに戻すと、覚えている PC と自動でつなぎ直します",
          },
        ]}
        value={remote ? ["remote"] : []}
        onValueChange={(value) => {
          setEdited(value.includes("remote"));
          if (save.isError) save.reset();
        }}
        disabled={save.isPending}
      />
      <div>
        <Button
          variant="secondary"
          disabled={!settings.data?.remote || !remote || save.isPending}
          onClick={(e) => {
            e.currentTarget.focus();
            onOpenDialog({ kind: "remote" });
          }}
        >
          リモート接続を開く
        </Button>
      </div>
    </SettingsForm>
  );
}
