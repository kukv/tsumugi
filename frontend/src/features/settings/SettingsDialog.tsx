import { useId, useState } from "react";
import { type AISettingsView, ApiError, errorMessage } from "../../api/client";
import { Button } from "../../ui/Button";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { TextField } from "../../ui/TextField";
import { enabledAIs } from "../model/enabledAIs";
import { aiNames } from "../model/labels";
import { useTree } from "../workspace/useTree";
import { AIFields, isThresholdValid } from "./AIFields";
import { type Locations, LocationsFields, useLocationsReady } from "./LocationsFields";
import { useSaveAISettings, useSaveKeepClosed, useSaveLocations, useSetRemote, useSettings } from "./useSettings";

type Props = { open: boolean; onOpenChange: (open: boolean) => void };

// 設定(置き場所、AI、リモート接続)。保存の失敗は欄の下に出す。
// 置き場所は変えたときだけ保存する(置き場所は変えても、すでにあるワークスペースやタスクのファイルは動かさない)。
// AI の設定と、クローズ済みを残す数も、変えたときだけ保存する。動いている会話がある AI をオフにするときは、止めてよいかを確かめてから保存する。
// リモート接続はチェックを触ったら保存する。失敗のあとに取り直すと画面の値が選んだ値と同じになりうるので、比べない。
// オフは置き場所より先に送り(置き場所の保存に失敗しても切れるように)、オンは置き場所のあとに送る
export function SettingsDialog({ open, onOpenChange }: Props) {
  // 閉じている間は描かず、開くたびに保存されている値から始める
  return open ? <SettingsContent onOpenChange={onOpenChange} /> : null;
}

// 判定の正本はバックエンド。「保存」を押せるかだけに使う
const isKeepValid = (n: number) => Number.isInteger(n) && n >= 0 && n <= 100;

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
  // AI の設定も、変えるまでは null で、保存されている値を出す
  const [editedAI, setEditedAI] = useState<AISettingsView | null>(null);
  const ai = editedAI ?? settings.data?.ai;
  const saveAI = useSaveAISettings();
  // クローズ済みを残す数も、変えるまでは null。欄が空のあいだは NaN
  const [editedKeep, setEditedKeep] = useState<number | null>(null);
  const keep = editedKeep ?? settings.data?.keepClosed ?? 0;
  const saveKeep = useSaveKeepClosed();
  const stopping = useStopping(settings.data?.ai, editedAI);
  // 会話を止めてよいかを確かめているか
  const [confirming, setConfirming] = useState(false);
  const pending = saveLocations.isPending || setRemote.isPending || saveAI.isPending || saveKeep.isPending;
  const error = saveAI.error ?? saveKeep.error ?? saveLocations.error ?? setRemote.error;
  // オンにした AI が使えないと、AI の設定も、そのあとに保存する残す数と置き場所とリモート接続のオンも保存しない
  const refusedAI = saveAI.error instanceof ApiError && saveAI.error.code === "conflict";
  // 欄を変えたときと保存を押し直したときは、前の保存の失敗は消す
  const resetErrors = () => {
    if (saveLocations.isError) saveLocations.reset();
    if (setRemote.isError) setRemote.reset();
    if (saveAI.isError) saveAI.reset();
    if (saveKeep.isError) saveKeep.reset();
  };
  const submit = async () => {
    if (stopping !== "" && !confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    resetErrors();
    try {
      if (editedRemote === false) await setRemote.mutateAsync(false);
      if (editedAI) await saveAI.mutateAsync(editedAI);
      if (editedKeep !== null) await saveKeep.mutateAsync(editedKeep);
      if (editedLocations) await saveLocations.mutateAsync(editedLocations);
      if (editedRemote === true) await setRemote.mutateAsync(true);
      onOpenChange(false);
    } catch {
      // 理由は欄の下に出す
    }
  };
  const changeLocations = (next: Locations) => {
    setEditedLocations(next);
    resetErrors();
  };
  const changeAI = (next: AISettingsView) => {
    setEditedAI(next);
    resetErrors();
  };
  const changeKeep = (next: number) => {
    setEditedKeep(next);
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
        // 確かめているあいだも、書きかけの欄を残す
        className={confirming ? "hidden" : "flex flex-col gap-5"}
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
        {ai && (
          <AIFields
            value={ai}
            onChange={changeAI}
            codexUnavailable={settings.data.codexUnavailable}
            disabled={pending}
          />
        )}
        <TextField
          label="クローズ済みのエージェントを残す数"
          hint="タスクごとに数え、超えた分は古いものから自動で削除します。変更が残っているものは削除しません"
          error={isKeepValid(keep) ? undefined : "0〜100 の整数を入力してください"}
          type="number"
          min={0}
          max={100}
          value={Number.isNaN(keep) ? "" : keep}
          onChange={(e) => changeKeep(e.target.valueAsNumber)}
          disabled={pending}
          className="max-w-24"
        />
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
          onValueChange={(value) => changeRemote(value.includes("remote"))}
          disabled={pending}
        />
        {error && (
          <ErrorText>
            {errorMessage(error)}
            {refusedAI && <span className="block">{unsavedNote(editedRemote === false)}</span>}
          </ErrorText>
        )}
      </form>
    );
  }
  // 読み込み中も読み込み後も同じ Dialog のまま中身だけを替える(付け直すとフォーカスが飛ぶ)
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={confirming ? "AI をオフ" : "設定"}
      footer={
        confirming ? (
          <>
            <Button variant="ghost" autoFocus onClick={() => setConfirming(false)}>
              キャンセル
            </Button>
            <Button key="stop" variant="primary" type="submit" form={formId}>
              オフにして保存
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              キャンセル
            </Button>
            <Button
              variant="primary"
              type="submit"
              form={formId}
              disabled={
                !settings.isSuccess ||
                (editedLocations !== null && !locationsReady) ||
                (editedAI !== null && !isThresholdValid(editedAI)) ||
                !isKeepValid(keep)
              }
              loading={pending}
            >
              保存
            </Button>
          </>
        )
      }
    >
      {confirming && <p className="m-0">{stopping}</p>}
      {body}
    </Dialog>
  );
}

// オンにした AI が使えず、保存をやめたときに、ほかの変更がどうなったかを伝える文。リモート接続のオフだけは、先に済んでいる
function unsavedNote(remoteOff: boolean): string {
  const state = remoteOff
    ? "リモート接続はオフにしましたが、ほかの変更は保存していません。"
    : "変更はどれも保存していません。";
  return `${state}オンにした AI をオフに戻すと、ほかの変更を保存できます。`;
}

// next にするとオフになる AI に、動いている会話があれば、止まることを伝える文を返す。無ければ空
function useStopping(saved: AISettingsView | undefined, next: AISettingsView | null): string {
  const tree = useTree();
  if (!saved || !next) return "";
  const agents = (tree.data ?? []).flatMap((w) => w.tasks.flatMap((t) => t.agents));
  return enabledAIs(saved)
    .filter((ai) => !next[ai].enabled)
    .map((ai) => ({ ai, count: agents.filter((a) => a.choice.ai === ai && a.status !== "stopped").length }))
    .filter(({ count }) => count > 0)
    .map(({ ai, count }) => `${aiNames[ai]} の会話が ${count} 件動いています。オフにすると停止します。`)
    .join("");
}
