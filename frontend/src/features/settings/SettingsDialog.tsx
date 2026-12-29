import { useId, useState } from "react";
import { errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { isLocal, withMachine } from "../../app/machines";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { type Locations, LocationsFields, useLocationsReady } from "./LocationsFields";
import { RemoteSettings } from "./RemoteSettings";
import { useSaveLocations, useSettings } from "./useSettings";

type Props = { open: boolean; onOpenChange: (open: boolean) => void };

// 設定(触っている PC の置き場所と、手元の PC ならリモート接続)。保存の失敗は欄の下に出す。
// 置き場所は変えたときだけ保存する(変えても、すでにあるワークスペースやタスクのファイルは動かさない)
export function SettingsDialog({ open, onOpenChange }: Props) {
  // 閉じている間は描かず、開くたびに保存されている値から始める
  return open ? <SettingsContent onOpenChange={onOpenChange} /> : null;
}

function SettingsContent({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const { machine } = useApp();
  const formId = useId();
  const settings = useSettings();
  // 置き場所は、変えるまでは null で、保存されている値を出す
  const [editedLocations, setEditedLocations] = useState<Locations | null>(null);
  const locations = editedLocations ?? {
    repoRoots: settings.data?.repoRoots ?? [],
    workspaceRoot: settings.data?.workspaceRoot ?? "",
  };
  const locationsReady = useLocationsReady(locations);
  const saveLocations = useSaveLocations({ refreshOnError: true });
  const pending = saveLocations.isPending;
  const submit = async () => {
    try {
      if (editedLocations) await saveLocations.mutateAsync(editedLocations);
      onOpenChange(false);
    } catch {
      // 理由は欄の下に出す
    }
  };
  const changeLocations = (next: Locations) => {
    setEditedLocations(next);
    if (saveLocations.isError) saveLocations.reset();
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
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pending) void submit();
        }}
      >
        <LocationsFields
          value={locations}
          onChange={changeLocations}
          createNote="保存時に作成します"
          disabled={pending}
        />
        {saveLocations.isError && <ErrorText>{errorMessage(saveLocations.error)}</ErrorText>}
      </form>
    );
  }
  // 読み込み中も読み込み後も同じ Dialog のまま中身だけを替える(付け直すとフォーカスが飛ぶ)
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={withMachine("設定", machine)}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={!settings.isSuccess || (editedLocations !== null && !locationsReady)}
            loading={pending}
          >
            保存
          </Button>
        </>
      }
    >
      {body}
      {isLocal(machine) && <RemoteSettings />}
    </Dialog>
  );
}
