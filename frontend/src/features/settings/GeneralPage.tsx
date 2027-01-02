import { useState } from "react";
import { TextField } from "../../ui/TextField";
import { SettingsForm } from "./SettingsForm";
import { useSaveKeepClosed, useSettings } from "./useSettings";

export function GeneralPage({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const settings = useSettings();
  const save = useSaveKeepClosed();
  const [edited, setEdited] = useState<number | null>(null);
  const keep = edited ?? settings.data?.keepClosed ?? 0;
  // 判定の正本はバックエンド。「保存」を押せるかだけに使う
  const valid = Number.isInteger(keep) && keep >= 0 && keep <= 100;

  return (
    <SettingsForm
      title="全般"
      settings={settings}
      dirty={edited !== null}
      onDirtyChange={onDirtyChange}
      onSave={() => save.mutate(keep, { onSuccess: () => setEdited(null) })}
      pending={save.isPending}
      disabled={!valid}
      error={save.error}
    >
      <TextField
        label="クローズ済みのエージェントを残す数"
        hint="タスクごとに数え、超えた分は古いものから自動で削除します。変更が残っているものは削除しません"
        error={valid ? undefined : "0〜100 の整数を入力してください"}
        type="number"
        min={0}
        max={100}
        value={Number.isNaN(keep) ? "" : keep}
        onChange={(e) => {
          setEdited(e.target.valueAsNumber);
          if (save.isError) save.reset();
        }}
        disabled={save.isPending}
        className="max-w-24"
      />
    </SettingsForm>
  );
}
