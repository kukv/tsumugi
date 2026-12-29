import { useId, useState } from "react";
import { errorMessage } from "../../api/client";
import { Button } from "../../ui/Button";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { type Locations, LocationsFields, useLocationsReady } from "./LocationsFields";
import { useSaveLocations, useSetRemote, useSettings } from "./useSettings";

type Props = { open: boolean; onOpenChange: (open: boolean) => void };

// 設定(置き場所とリモート接続)。保存の失敗は欄の下に出す。
// どちらも変えたときだけ保存し、置き場所を先にする(置き場所は変えても、すでにあるワークスペースやタスクのファイルは動かさない)
export function SettingsDialog({ open, onOpenChange }: Props) {
  // 閉じている間は描かず、開くたびに保存されている値から始める
  return open ? <SettingsContent onOpenChange={onOpenChange} /> : null;
}

function SettingsContent({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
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
  // リモート接続も、変えるまでは null で、保存されている値を出す
  const [editedRemote, setEditedRemote] = useState<boolean | null>(null);
  const remote = editedRemote ?? settings.data?.remote ?? false;
  const setRemote = useSetRemote();
  const pending = saveLocations.isPending || setRemote.isPending;
  const error = saveLocations.error ?? setRemote.error;
  const submit = async () => {
    try {
      if (editedLocations) await saveLocations.mutateAsync(editedLocations);
      if (editedRemote !== null && editedRemote !== settings.data?.remote) await setRemote.mutateAsync(editedRemote);
      onOpenChange(false);
    } catch {
      // 理由は欄の下に出す
    }
  };
  // 欄を変えたら、前の保存の失敗は消す
  const resetErrors = () => {
    if (saveLocations.isError) saveLocations.reset();
    if (setRemote.isError) setRemote.reset();
  };
  const changeLocations = (next: Locations) => {
    setEditedLocations(next);
    resetErrors();
  };
  const changeRemote = (next: boolean) => {
    setEditedRemote(next);
    resetErrors();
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
        <CheckboxGroup
          label="開発中の機能"
          options={[
            {
              value: "remote",
              label: "リモート接続",
              description:
                "別の PC の tsumugi とつなぐ機能です。オンにすると、サイドバーに「リモート接続」が出ます。オフにすると、すぐに切断します",
            },
          ]}
          value={remote ? ["remote"] : []}
          onValueChange={(value) => changeRemote(value.includes("remote"))}
          disabled={pending}
        />
        {error && <ErrorText>{errorMessage(error)}</ErrorText>}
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
    </Dialog>
  );
}
