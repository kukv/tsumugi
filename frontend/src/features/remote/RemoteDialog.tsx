import { type MouseEvent, type ReactNode, useId, useRef, useState } from "react";
import { errorMessage, type RemoteView } from "../../api/client";
import { Button } from "../../ui/Button";
import { ConnectionState } from "../../ui/ConnectionState";
import { Dialog } from "../../ui/Dialog";
import { ErrorState } from "../../ui/ErrorState";
import { ErrorText } from "../../ui/ErrorText";
import { Spinner } from "../../ui/Spinner";
import { TextField } from "../../ui/TextField";
import { CopyButton } from "../conversation/CodeBlock";
import { AddressDialog } from "./AddressDialog";
import { AllowSendDialog } from "./AllowSendDialog";
import { RenewKeyDialog } from "./RenewKeyDialog";
import { RevokeDialog } from "./RevokeDialog";
import { useConnecting, useConnectRemote, useIssueRemoteCode, useRemoteStatus, useSetRemoteSend } from "./useRemote";

// 別の PC の tsumugi とつなぐ。開いているあいだだけ描くので、入力と前の失敗は閉じると消える
export function RemoteDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const status = useRemoteStatus();

  let body;
  if (status.data) {
    body = (
      <>
        {/* 使えない間は相手を読めていないので、「覚えている PC はありません」と出さない */}
        {(!status.data.blocked || status.data.peers.length > 0) && (
          <Peers peers={status.data.peers} listenError={status.data.listenError} />
        )}
        {status.data.blocked ? (
          <ErrorText>{status.data.blocked}</ErrorText>
        ) : (
          <>
            <Offer code={status.data.code} addresses={status.data.addresses} />
            <Connect waitingNumber={status.data.waitingNumber} />
          </>
        )}
        <Key canRenew={status.data.canRenewKey} blocked={status.data.blocked} peers={status.data.peers} />
      </>
    );
  } else if (status.isError) {
    body = (
      <ErrorState
        message={errorMessage(status.error)}
        onRetry={() => void status.refetch()}
        retrying={status.isFetching}
      />
    );
  } else {
    body = (
      <div className="flex justify-center p-6 text-ink-sub">
        <Spinner />
      </div>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange} title="リモート接続">
      <div className="flex flex-col gap-5">
        <p className="m-0 text-xs text-ink-sub">
          自分の PC
          だけをつないでください。ほかの人からもらった接続コードは入れないでください。つなぐと、互いのタスクと会話が見えます。会話に書かれた内容は、そのまま見えます。相手からの送信は、相手ごとに許可するまで受け付けません
        </p>
        {body}
      </div>
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h3 id={titleId} className="m-0 text-xs font-semibold text-ink">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Peers({ peers, listenError }: Pick<RemoteView, "peers" | "listenError">) {
  // 取り消しを確かめている相手
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const revoking = peers.find((peer) => peer.id === revokingId);
  // 消えた相手が同じ id で戻っても、確かめを開き直さない
  if (revokingId !== null && !revoking) setRevokingId(null);
  // 送信の許可を確かめている相手。扱いは取り消しと同じ
  const [allowingId, setAllowingId] = useState<string | null>(null);
  const allowing = peers.find((peer) => peer.id === allowingId);
  if (allowingId !== null && !allowing) setAllowingId(null);
  // アドレスを直している相手。消えるか、アドレスの役が無くなったら閉じる
  const [addressingId, setAddressingId] = useState<string | null>(null);
  const addressing = peers.find((peer) => peer.id === addressingId);
  const address = addressing?.address ?? null;
  if (addressingId !== null && address === null) setAddressingId(null);
  return (
    <Section title="相手の PC">
      <div aria-live="polite">
        {peers.length === 0 ? (
          <p className="m-0 text-ink-sub">覚えている PC はありません</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {peers.map((peer) => (
              <PeerRow
                key={peer.id}
                peer={peer}
                onRevoke={() => setRevokingId(peer.id)}
                onChangeAddress={() => setAddressingId(peer.id)}
                onAllowSend={() => setAllowingId(peer.id)}
              />
            ))}
          </ul>
        )}
      </div>
      {listenError && <ErrorText>{listenError}</ErrorText>}
      <p className="m-0 text-xs text-ink-sub">
        切断されても、両方の tsumugi
        が動いていてリモート接続がオンなら、自動でつなぎ直します。つながらないようにするには、「取り消す」を押してください
      </p>
      {allowing && <AllowSendDialog key={allowing.id} peer={allowing} onClose={() => setAllowingId(null)} />}
      {revoking && <RevokeDialog key={revoking.id} peer={revoking} onClose={() => setRevokingId(null)} />}
      {addressing && address !== null && (
        <AddressDialog key={addressing.id} peer={{ ...addressing, address }} onClose={() => setAddressingId(null)} />
      )}
    </Section>
  );
}

function PeerRow({
  peer,
  onRevoke,
  onChangeAddress,
  onAllowSend,
}: {
  peer: RemoteView["peers"][number];
  onRevoke: () => void;
  onChangeAddress: () => void;
  onAllowSend: () => void;
}) {
  const nameId = useId();
  // ここから呼ぶのは「許可をやめる」だけ(許可は確かめの中から)
  const { change: stop, changing, stopping } = useSetRemoteSend(peer.id);
  // macOS の WebKit は、ボタンをマウスで押してもフォーカスを当てない。ダイアログを閉じたときに戻れるよう、自分で当てる
  const press = (open: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.focus();
    open();
  };
  return (
    <li className="flex flex-col">
      {/* 名前は相手が決めた文字。長ければ切り、全体は触れると出る。状態は名前の横に、色と印を付けて出す(名前の文字と見間違えないよう、幅を縮めない) */}
      <div className="flex items-center gap-2">
        <span id={nameId} title={peer.name} className="min-w-0 truncate">
          {peer.name}
        </span>
        <ConnectionState connected={peer.connected} />
      </div>
      {peer.address !== null && <span className="text-xs break-all text-ink-sub">アドレス {peer.address}</span>}
      {peer.problem && <span className="text-xs text-danger">{peer.problem}</span>}
      {/* 確認番号は、つなぐときに相手と見比べるだけなので、小さくして下げる */}
      <span className="text-2xs text-ink-sub">確認番号 {peer.number}</span>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <span className="text-xs text-ink-sub">
          この PC への送信: {peer.acceptsSend ? "許可しています" : "許可していません"}
        </span>
        {/* やめ終わるまでと失敗したあとは、許可していない表示でも、やり直せるようにする */}
        {peer.acceptsSend || stopping || stop.isError ? (
          <Button
            variant="secondary"
            size="sm"
            aria-describedby={nameId}
            loading={changing}
            onClick={() => stop.mutate(false)}
          >
            許可をやめる
          </Button>
        ) : (
          <Button variant="secondary" size="sm" aria-describedby={nameId} onClick={press(onAllowSend)}>
            許可する
          </Button>
        )}
      </div>
      {stop.isError && <ErrorText>{errorMessage(stop.error)}</ErrorText>}
      <div className="mt-1 flex gap-2">
        <Button variant="secondary" size="sm" aria-describedby={nameId} onClick={press(onRevoke)}>
          取り消す
        </Button>
        {peer.address !== null && (
          <Button variant="secondary" size="sm" aria-describedby={nameId} onClick={press(onChangeAddress)}>
            アドレスを変更
          </Button>
        )}
      </div>
    </li>
  );
}

// この PC の鍵の作り直し。確かめを開いている間は、作り直せなくなって節が消えても残す(閉じるのは確かめが決める)
function Key({ canRenew, blocked, peers }: { canRenew: boolean } & Pick<RemoteView, "blocked" | "peers">) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      {canRenew && (
        <Section title="この PC の鍵">
          <Button
            variant="secondary"
            className="self-start"
            onClick={(e) => {
              // 相手の行のボタンと同じく、閉じたときに戻れるよう、自分でフォーカスを当てる
              e.currentTarget.focus();
              setConfirming(true);
            }}
          >
            鍵を再作成
          </Button>
        </Section>
      )}
      {confirming && (
        <RenewKeyDialog
          canRenew={canRenew}
          broken={blocked !== null}
          peers={peers}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}

// 接続コードを作る側。コードは期限が切れるか使われると空になり、欄ごと消える
function Offer({ code, addresses }: Pick<RemoteView, "code" | "addresses">) {
  const issue = useIssueRemoteCode();
  const addressesId = useId();
  return (
    <Section title="この PC につなぐ">
      {code && (
        <>
          <div className="flex items-start gap-2">
            <code className="min-w-0 flex-1 font-mono text-xs break-all">{code}</code>
            {/* 作り直したら「コピー済み」を持ち越さない */}
            <CopyButton key={code} text={code} />
          </div>
          <p className="m-0 text-xs text-ink-sub">10 分以内に、相手の PC で入力してください。使えるのは 1 回だけです</p>
          {addresses.length > 0 && (
            <div className="flex flex-col gap-1">
              <p id={addressesId} className="m-0 text-xs font-medium">
                この PC のアドレス
              </p>
              <ul aria-labelledby={addressesId} className="m-0 flex list-none flex-col p-0">
                {addresses.map(({ name, address }) => (
                  <li key={`${name} ${address}`}>
                    <span className="font-mono text-xs">{address}</span>{" "}
                    <span className="text-xs text-ink-sub">{name}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="m-0 text-xs text-ink-sub">
            つながらないときは、ファイアウォールで tsumugi の受信を許可するか、相手の PC で接続コードを作成してください
          </p>
        </>
      )}
      <Button variant="secondary" className="self-start" loading={issue.isPending} onClick={() => issue.mutate()}>
        {code ? "接続コードを再作成" : "接続コードを作成"}
      </Button>
      {issue.isError && <ErrorText>{errorMessage(issue.error)}</ErrorText>}
    </Section>
  );
}

// 接続コードを入れる側。相手の返事まで待つ。waitingNumber は、相手の許可を待つ間の、この PC の確認番号
function Connect({ waitingNumber }: Pick<RemoteView, "waitingNumber">) {
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const connect = useConnectRemote();
  const connecting = useConnecting();
  const addressField = useRef<HTMLInputElement>(null);
  const ready = address.trim() !== "" && code.trim() !== "";
  // 欄を変えたら、前の失敗は消す
  const change = (set: (value: string) => void, value: string) => {
    set(value);
    if (connect.isError) connect.reset();
  };
  return (
    <Section title="相手の PC につなぐ">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || connecting) return;
          connect.mutate(
            { address, code },
            {
              onSuccess: () => {
                setAddress("");
                setCode("");
                // 成功が分かるように、次の入力の先頭へ移る(閉じていれば呼ばれない)
                addressField.current?.focus();
              },
            },
          );
        }}
      >
        <TextField
          ref={addressField}
          label="アドレス"
          autoComplete="off"
          spellCheck={false}
          readOnly={connect.isPending}
          value={address}
          onChange={(e) => change(setAddress, e.target.value)}
        />
        <TextField
          label="接続コード"
          autoComplete="off"
          spellCheck={false}
          readOnly={connect.isPending}
          value={code}
          onChange={(e) => change(setCode, e.target.value)}
        />
        {/* 読み上げの範囲は、待っていないときから置いておく(後から足した範囲は読み上げられない) */}
        <div aria-live="polite">
          {waitingNumber && (
            <>
              <p className="m-0">相手の PC で 90 秒以内に許可してください</p>
              <p className="m-0 font-mono text-xs">この PC の確認番号 {waitingNumber}</p>
            </>
          )}
        </div>
        {connect.isError && <ErrorText>{errorMessage(connect.error)}</ErrorText>}
        <Button variant="primary" type="submit" className="self-end" disabled={!ready} loading={connecting}>
          接続
        </Button>
      </form>
    </Section>
  );
}
