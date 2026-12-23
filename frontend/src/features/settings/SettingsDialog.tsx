import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { errorMessage, type SettingsView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { Spinner } from "../../ui/Spinner";
import { TextField } from "../../ui/TextField";
import { type Locations, LocationsFields, useLocationsReady } from "./LocationsFields";

type Props = { open: boolean; onOpenChange: (open: boolean) => void };

// 設定(置き場所と、ターミナルを開くコマンド)。{script} を含むかは Go が判定し、エラーは欄の下に出す。
// 置き場所は変えたときだけ保存する(変えても、すでにあるワークスペースやタスクのファイルは動かさない)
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
  // 置き場所も、変えるまでは null で、保存されている値を出す
  const [editedLocations, setEditedLocations] = useState<Locations | null>(null);
  const locations = editedLocations ?? {
    repoRoots: settings.data?.repoRoots ?? [],
    workspaceRoot: settings.data?.workspaceRoot ?? "",
  };
  const locationsReady = useLocationsReady(locations);
  const save = useMutation({
    // 既定の値は Go が保存のときに見ないので、読んだ値をそのまま返す
    mutationFn: (current: SettingsView) => api.saveSettings({ ...current, terminalCommand: command }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["settings"] }),
  });
  const saveLocations = useMutation({
    mutationFn: (next: Locations) =>
      api.saveLocations({ repoRoots: next.repoRoots, workspaceRoot: next.workspaceRoot.trim() }),
    // 置き場所が変わると、リポジトリの一覧と、取り込んだワークスペースが変わる。取り込みに失敗しても保存は済んでいるので、成否によらず取り直す
    onSettled: () =>
      Promise.all(
        [["settings"], ["tree"], ["repos"]].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
  });
  const pending = save.isPending || saveLocations.isPending;
  const submit = async (current: SettingsView) => {
    try {
      await save.mutateAsync(current);
      if (editedLocations) await saveLocations.mutateAsync(editedLocations);
      onOpenChange(false);
    } catch {
      // 理由はそれぞれの欄の下に出す
    }
  };
  const change = (value: string) => {
    setEdited(value);
    if (save.isError) save.reset();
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
          if (!pending) void submit(settings.data);
        }}
      >
        <LocationsFields
          value={locations}
          onChange={changeLocations}
          createNote="保存するときに作ります"
          disabled={pending}
        />
        {saveLocations.isError && (
          <p role="alert" className="m-0 text-xs text-danger">
            {errorMessage(saveLocations.error)}
          </p>
        )}
        <div className="flex flex-col gap-2">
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
            <Button variant="ghost" size="sm" onClick={() => change(settings.data.defaultTerminalCommand)}>
              既定に戻す
            </Button>
          </div>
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
