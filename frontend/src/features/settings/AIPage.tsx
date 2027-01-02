import { useState } from "react";
import type { AISettingsView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { enabledAIs } from "../model/enabledAIs";
import { aiNames } from "../model/labels";
import { useTree } from "../workspace/useTree";
import { AIFields, isThresholdValid } from "./AIFields";
import { SettingsForm } from "./SettingsForm";
import { useSaveAISettings, useSettings } from "./useSettings";

export function AIPage({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const settings = useSettings();
  const save = useSaveAISettings();
  const [edited, setEdited] = useState<AISettingsView | null>(null);
  const [confirming, setConfirming] = useState(false);
  const ai = edited ?? settings.data?.ai;
  const stopping = useStopping(settings.data?.ai, edited);

  const submit = () => {
    if (!edited) return;
    setConfirming(false);
    save.mutate(edited, { onSuccess: () => setEdited(null) });
  };

  return (
    <>
      <SettingsForm
        title="AI とモデル"
        settings={settings}
        dirty={edited !== null}
        onDirtyChange={onDirtyChange}
        onSave={() => {
          if (stopping) setConfirming(true);
          else submit();
        }}
        pending={save.isPending}
        disabled={!ai || !isThresholdValid(ai)}
        error={save.error}
      >
        {ai && (
          <AIFields
            value={ai}
            onChange={(next) => {
              setEdited(next);
              if (save.isError) save.reset();
            }}
            codexUnavailable={settings.data?.codexUnavailable ?? ""}
            disabled={save.isPending}
          />
        )}
      </SettingsForm>
      {confirming && (
        <Dialog
          open
          onOpenChange={setConfirming}
          title="AI をオフ"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                キャンセル
              </Button>
              <Button variant="danger" onClick={submit}>
                オフにして保存
              </Button>
            </>
          }
        >
          <p className="m-0">{stopping}</p>
        </Dialog>
      )}
    </>
  );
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
