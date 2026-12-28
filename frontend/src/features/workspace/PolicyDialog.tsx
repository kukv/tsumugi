import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { errorMessage, type PolicyView, type WorkspaceView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { withMachine } from "../../app/machines";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { TextArea } from "../../ui/TextArea";

type Props = {
  // null なら閉じている
  workspace: WorkspaceView | null;
  onClose: () => void;
};

// ワークスペースの方針(tsumugi.md)の全体を 1 つの欄で編集する
export function PolicyDialog({ workspace, onClose }: Props) {
  // 閉じているあいだは描かず、開くたびに読み直す
  return workspace ? <PolicyEditor key={workspace.name} workspace={workspace} onClose={onClose} /> : null;
}

function PolicyEditor({ workspace, onClose }: Props & { workspace: WorkspaceView }) {
  const { api, keys, machine } = useApp();
  const field = useRef<HTMLTextAreaElement>(null);
  const policy = useQuery({
    queryKey: keys.policy(workspace.name),
    queryFn: () => api.policy(workspace.name),
    // 編集の元が途中で入れ替わると、ほかの変更に気づかず上書きするので、開いているあいだは取り直さない。
    // 閉じたら捨て、開くたびに読む
    staleTime: Infinity,
    gcTime: 0,
  });
  // ほかの変更に気づいて読み込んだ、新しい編集の元
  const [reloaded, setReloaded] = useState<PolicyView | null>(null);
  // 書いた文。まだ触っていなければ null
  const [edited, setEdited] = useState<string | null>(null);
  // 保存を断られたときの、今のファイルの方針
  const [conflict, setConflict] = useState<PolicyView | null>(null);
  const [confirming, setConfirming] = useState(false);

  const base = reloaded ?? policy.data;
  const text = edited ?? base?.text ?? "";
  const dirty = base !== undefined && text !== base.text;

  const save = useMutation({
    mutationFn: (from: PolicyView) => api.savePolicy(workspace.name, text, from.text),
    onSuccess: ({ saved, current }) => {
      if (saved) onClose();
      else setConflict(current);
    },
  });

  const close = () => {
    if (save.isPending) return;
    if (dirty) setConfirming(true);
    else onClose();
  };

  const footer = confirming ? (
    <>
      <p role="alert" className="m-0 flex-1 self-center">
        保存していない変更があります。
      </p>
      <Button
        variant="secondary"
        autoFocus
        onClick={() => {
          setConfirming(false);
          field.current?.focus();
        }}
      >
        編集を続行
      </Button>
      <Button variant="danger" onClick={onClose}>
        破棄して閉じる
      </Button>
    </>
  ) : (
    <>
      <Button variant="ghost" disabled={save.isPending} onClick={close}>
        キャンセル
      </Button>
      <Button
        variant="primary"
        disabled={!dirty || conflict !== null}
        loading={save.isPending}
        onClick={() => base && save.mutate(base)}
      >
        保存
      </Button>
    </>
  );

  return (
    <Dialog
      open
      wide
      onOpenChange={(open) => !open && close()}
      title={withMachine(`${workspace.title} の方針`, machine)}
      footer={footer}
    >
      {base ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-xs text-ink-sub">
            これから起動するリードとエージェントに効きます。動いているものには、アプリを起動し直して再開したときから効きます。
          </p>
          {!base.exists && <Banner>まだファイルがありません。雛形を表示しています。</Banner>}
          {conflict && (
            <div role="alert">
              <Banner
                tone="warning"
                action={
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={save.isPending}
                      onClick={() => {
                        setReloaded(conflict);
                        setEdited(null);
                        setConflict(null);
                        field.current?.focus();
                      }}
                    >
                      編集を破棄して再読み込み
                    </Button>
                    <Button variant="danger" size="sm" disabled={save.isPending} onClick={() => save.mutate(conflict)}>
                      上書き保存
                    </Button>
                  </>
                }
              >
                ほかで変更されています。
              </Banner>
            </div>
          )}
          <TextArea
            ref={field}
            label="tsumugi.md"
            hint="「## リード」と「## エージェント」の節が、それぞれの指示に足されます。"
            autoFocus
            spellCheck={false}
            readOnly={save.isPending}
            value={text}
            className="h-[48vh] font-mono text-xs"
            onChange={(e) => {
              setEdited(e.target.value);
              if (save.isError) save.reset();
            }}
          />
          {save.isError && <ErrorText>{errorMessage(save.error)}</ErrorText>}
        </div>
      ) : policy.isError ? (
        <ErrorState
          message={errorMessage(policy.error)}
          onRetry={() => void policy.refetch()}
          retrying={policy.isFetching}
        />
      ) : (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      )}
    </Dialog>
  );
}
