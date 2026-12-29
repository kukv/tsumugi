import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { errorMessage, type MachineView, type PairingView, type RemoteSettingsView } from "../../api/client";
import type { RemoteApi } from "../../api/remote";
import { useApp } from "../../app/AppProviders";
import { machineStateLabel } from "../../app/machines";
import { useMachines } from "../../app/useMachines";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { CheckboxGroup } from "../../ui/CheckboxGroup";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { TextField } from "../../ui/TextField";
import { useRemoteActions, useRemoteSettings } from "./useRemoteSettings";

// 設定の「リモート接続」の欄。いつも手元の PC の設定で、変えるとすぐ効く。
// 出すかどうかが分かるまで(読み込み中)は、何も出さない
export function RemoteSettings() {
  const { remote } = useApp();
  return remote ? <RemoteSettingsSection api={remote.api} /> : null;
}

function RemoteSettingsSection({ api }: { api: RemoteApi }) {
  const titleId = useId();
  // 出しているコードと、出したときに許可していた PC
  const [shown, setShown] = useState<{ pairing: PairingView; peers: string[] } | null>(null);
  const settings = useRemoteSettings(api, shown !== null);

  let body;
  if (settings.data) {
    // この版で使えるものが無い
    if (!settings.data.ready && settings.data.distros.length === 0) return null;
    // コードが使われて PC が増えたら、コードはもう使えないのでしまう
    if (shown && settings.data.peers.some((p) => !shown.peers.includes(p.id))) setShown(null);
    body = (
      <Fields
        api={api}
        settings={settings.data}
        pairing={shown?.pairing ?? null}
        onPairing={(pairing) => setShown(pairing && { pairing, peers: settings.data?.peers.map((p) => p.id) ?? [] })}
      />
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
    return null;
  }
  return (
    <section aria-labelledby={titleId} className="mt-5 flex flex-col gap-5 border-t border-line pt-5">
      <div className="flex flex-col gap-1">
        <h2 id={titleId} className="m-0 text-ui font-semibold">
          リモート接続
        </h2>
        <p className="m-0 text-xs text-ink-sub">変更はすぐに反映されます</p>
      </div>
      {body}
    </section>
  );
}

const accessValue = "access";

function Fields({
  api,
  settings,
  pairing,
  onPairing,
}: {
  api: RemoteApi;
  settings: RemoteSettingsView;
  pairing: PairingView | null;
  onPairing: (pairing: PairingView | null) => void;
}) {
  const { setAccess, startPairing, revoke, setDistro } = useRemoteActions(api);
  return (
    <>
      {settings.ready && (
        <>
          <div className="flex flex-col gap-1.5">
            <CheckboxGroup
              label="受け付け"
              options={[{ value: accessValue, label: "ほかの PC からの接続を許可" }]}
              value={settings.on ? [accessValue] : []}
              onValueChange={(v) => {
                // 受け付けを止めると、出しているコードも使えない
                onPairing(null);
                setAccess.mutate(v.includes(accessValue));
              }}
              disabled={setAccess.isPending}
            />
            {settings.problem !== "" && <Problem on={settings.on}>{settings.problem}</Problem>}
            {setAccess.isError && <ErrorText>{errorMessage(setAccess.error)}</ErrorText>}
          </div>

          <Group label="この PC を操作できる PC">
            {settings.peers.length === 0 && <p className="m-0 text-ink-sub">まだありません</p>}
            {settings.peers.map((peer) => (
              <Row key={peer.id} name={peer.name}>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`${peer.name} の許可を取り消し`}
                  loading={revoke.isPending && revoke.variables === peer.id}
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(peer.id)}
                >
                  許可を取り消し
                </Button>
              </Row>
            ))}
            {revoke.isError && <ErrorText>{errorMessage(revoke.error)}</ErrorText>}
            {pairing && <PairingCode key={pairing.code} pairing={pairing} onExpire={() => onPairing(null)} />}
            <div>
              <Button
                variant="secondary"
                size="sm"
                disabled={!settings.on}
                loading={startPairing.isPending}
                onClick={() => startPairing.mutate(undefined, { onSuccess: onPairing })}
              >
                {pairing ? "コードを再発行" : "PC を追加"}
              </Button>
            </div>
            {startPairing.isError && <ErrorText>{errorMessage(startPairing.error)}</ErrorText>}
          </Group>

          <Machines api={api} />
        </>
      )}

      {settings.distros.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <CheckboxGroup
            label="WSL"
            options={settings.distros.map((d) => ({ value: d.name, label: d.name }))}
            value={settings.distros.filter((d) => d.on).map((d) => d.name)}
            onValueChange={(names) => {
              const changed = settings.distros.find((d) => d.on !== names.includes(d.name));
              if (changed) setDistro.mutate({ name: changed.name, on: !changed.on });
            }}
            disabled={setDistro.isPending}
          />
          {setDistro.isError && <ErrorText>{errorMessage(setDistro.error)}</ErrorText>}
        </div>
      )}
    </>
  );
}

// 受け付けについての知らせ。オンなら、接続を受けられない失敗として赤い字で出す。
// オフなら、オンにできない失敗と取り違えないよう、注意の帯にする(オフにはなっているが、公開が残っているなど)
function Problem({ on, children }: { on: boolean; children: string }) {
  if (on) return <ErrorText>{children}</ErrorText>;
  return (
    <div role="alert">
      <Banner tone="warning">{children}</Banner>
    </div>
  );
}

function PairingCode({ pairing, onExpire }: { pairing: PairingView; onExpire: () => void }) {
  const expires = new Date(pairing.expiresAt);
  useEffect(() => {
    const timer = setTimeout(onExpire, new Date(pairing.expiresAt).getTime() - Date.now());
    return () => clearTimeout(timer);
    // 期限はコードごとに 1 つ。描き直しで onExpire が替わっても測り直さない
    // oxlint-disable-next-line react/exhaustive-deps
  }, [pairing]);
  return (
    <Card>
      <div role="status" className="flex flex-col gap-1">
        <span className="text-xs text-ink-sub">
          操作する PC の「リモート接続」で、この PC の名前とコードを入力します
        </span>
        <span className="font-mono text-lg font-semibold tracking-widest select-text">{pairing.code}</span>
        <span className="text-xs text-ink-sub">
          {expires.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })} まで有効
        </span>
      </div>
    </Card>
  );
}

// この PC から操作する PC(WSL と、中継の先の PC は、つなぐ相手として足したものではないので出さない)
function Machines({ api }: { api: RemoteApi }) {
  const { machines } = useMachines();
  const { pair, remove } = useRemoteActions(api);
  const [host, setHost] = useState("");
  const [code, setCode] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const added = machines.filter((m) => m.kind === "remote" && m.via === "");
  const ready = host.trim() !== "" && code.trim() !== "";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || pair.isPending) return;
    pair.mutate(
      { host: host.trim(), code: code.trim() },
      {
        onSuccess: () => {
          setHost("");
          setCode("");
        },
      },
    );
  };
  const edit = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    if (pair.isError) pair.reset();
  };
  return (
    <Group label="この PC から操作する PC">
      {added.length === 0 && <p className="m-0 text-ink-sub">まだありません</p>}
      {added.map((machine) => (
        <Row key={machine.id} name={machine.name} note={machineStateLabel(machine.state)}>
          {removing === machine.id ? (
            <ConfirmRemove
              machine={machine}
              pending={remove.isPending}
              onCancel={() => setRemoving(null)}
              onRemove={() => remove.mutate(machine.id, { onSuccess: () => setRemoving(null) })}
            />
          ) : (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`${machine.name} を外す`}
              disabled={remove.isPending}
              onClick={() => setRemoving(machine.id)}
            >
              外す
            </Button>
          )}
        </Row>
      ))}
      {remove.isError && <ErrorText>{errorMessage(remove.error)}</ErrorText>}
      <form aria-label="操作する PC を追加" className="flex flex-col gap-2" onSubmit={submit}>
        <TextField
          label="PC の名前"
          hint="Tailscale での名前"
          autoComplete="off"
          spellCheck={false}
          value={host}
          disabled={pair.isPending}
          onChange={edit(setHost)}
        />
        <TextField
          label="コード"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          value={code}
          disabled={pair.isPending}
          onChange={edit(setCode)}
        />
        {pair.isError && <ErrorText>{errorMessage(pair.error)}</ErrorText>}
        <div>
          <Button variant="secondary" size="sm" type="submit" disabled={!ready} loading={pair.isPending}>
            接続
          </Button>
        </div>
      </form>
    </Group>
  );
}

// 入れ直すには相手の PC の前に行く必要があるので、外す前に確かめる
function ConfirmRemove({
  machine,
  pending,
  onCancel,
  onRemove,
}: {
  machine: MachineView;
  pending: boolean;
  onCancel: () => void;
  onRemove: () => void;
}) {
  return (
    <div role="alert" className="flex w-full flex-wrap items-center justify-end gap-2">
      <p className="m-0 min-w-0 flex-1 text-xs">もう一度つなぐには、{machine.name} でコードを出す必要があります。</p>
      <Button variant="ghost" size="sm" autoFocus disabled={pending} onClick={onCancel}>
        キャンセル
      </Button>
      <Button variant="danger" size="sm" aria-label={`${machine.name} を外す`} loading={pending} onClick={onRemove}>
        外す
      </Button>
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
      <span id={id} className="text-xs font-medium text-ink">
        {label}
      </span>
      {children}
    </div>
  );
}

function Row({ name, note = "", children }: { name: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-control bg-surface-2 py-1 pr-1 pl-2.5">
      <span className="min-w-0 flex-1 text-ui break-all">{name}</span>
      {note && <span className="shrink-0 text-xs text-ink-sub">{note}</span>}
      {children}
    </div>
  );
}
