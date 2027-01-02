import { useEffect } from "react";
import { errorMessage, type RemoteView } from "../../api/client";
import { Button } from "../../ui/Button";
import { ConnectionState } from "../../ui/ConnectionState";
import { Dialog } from "../../ui/Dialog";
import { ErrorText } from "../../ui/ErrorText";
import { useRenewRemoteKey } from "./useRemote";

// broken は、鍵か相手の記録が壊れていて、相手を読めていないこと
type Shown = { broken: boolean; peers: RemoteView["peers"] };
type Props = Shown & { canRenew: boolean; onClose: () => void };

// 鍵を作り直すと相手の全部とつなぎ直しになるので、何を忘れるかを出して確かめる
export function RenewKeyDialog({ canRenew, broken, peers, onClose }: Props) {
  const { renew, renewing, sending } = useRenewRemoteKey<Shown>();
  // 送るとすぐに相手が消えるので、返事が来るまでは送った時点の中身を出し続ける
  const shown = sending ?? { broken, peers };
  // 送る前にほかの理由で作り直せなくなったら閉じる。返事を待つ間と、失敗の理由を出している間は閉じない
  const stale = !canRenew && !renewing && !renew.isError;
  useEffect(() => {
    if (stale) onClose();
  }, [stale, onClose]);
  const known = !shown.broken && shown.peers.length > 0;
  // 失敗のあと作り直せなくなっていたら、説明は今の状態に合わないので、理由だけを出す
  const onlyError = renew.isError && !canRenew && !renewing;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="鍵の再作成"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          <Button
            variant="danger"
            loading={renewing}
            disabled={onlyError}
            onClick={() => renew.mutate({ broken, peers }, { onSuccess: onClose })}
          >
            再作成
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        {!onlyError && (
          <>
            <p className="m-0">
              鍵を再作成しますか?{" "}
              {shown.broken
                ? "覚えている PC をすべて忘れます。"
                : known
                  ? "次の PC をすべて忘れ、すぐに切断します。"
                  : "すぐに切断します。"}
              もう一度つなぐには、新しい接続コードと許可が要ります
            </p>
            {shown.broken && (
              <p className="m-0">
                読めないので、一覧は出せません。先に、設定でリモート接続をオフにしてからオンに戻し、直らないか試してください
              </p>
            )}
            {known && (
              // 長い一覧は中でスクロールする。キーボードでもスクロールできるように、フォーカスを受ける
              <div role="group" aria-label="忘れる PC" tabIndex={0} className="max-h-40 overflow-y-auto">
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {shown.peers.map((peer) => (
                    <li key={peer.id} className="flex flex-col">
                      {/* 名前は相手が決めた文字で、切れ目が無いこともあるので、途中で折り返す */}
                      <span className="font-semibold break-words">{peer.name}</span>
                      <ConnectionState connected={peer.connected} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="m-0">
              {(shown.broken || known) && "切断中の PC には古い記録が残ります。相手の PC でも取り消してください。"}
              {/* 前に取り消した相手や、途中まで消えて押し直したときは、0 台でも相手の PC に古い記録が残りうる */}
              鍵が漏れた疑いがあるときは、すべての相手の PC で、この PC が一覧に残っていないか確かめてください
            </p>
          </>
        )}
        {renew.isError && <ErrorText>{errorMessage(renew.error)}</ErrorText>}
      </div>
    </Dialog>
  );
}
