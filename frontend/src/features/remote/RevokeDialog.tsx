import { useState } from "react";
import { errorMessage, type RemoteView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorText } from "../../ui/ErrorText";
import { useRevokeRemote } from "./useRemote";

type Props = {
  peer: RemoteView["peers"][number];
  onClose: () => void;
};

// 覚えた相手を取り消すと、つなぎ直すのに両方の PC の操作が要るので、先に確かめる
export function RevokeDialog({ peer, onClose }: Props) {
  const { revoke, revoking } = useRevokeRemote(peer.id);
  // 送ると先に切れる。送るときにつながっていた相手には伝わるので、そのあとは文を変えない
  const [sentLost, setSentLost] = useState<boolean | null>(null);
  const lost = sentLost ?? !peer.connected;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="相手の取り消し"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          <Button
            variant="danger"
            loading={revoking}
            onClick={() => {
              setSentLost(lost);
              revoke.mutate(undefined, { onSuccess: onClose });
            }}
          >
            取り消す
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        {/* 名前は相手が決めた文字で、切れ目が無いこともあるので、途中で折り返す */}
        <p className="m-0 break-words">
          <span className="font-semibold">{peer.name}</span> を取り消しますか?
          すぐに切断し、もう一度つなぐには新しい接続コードと許可が要ります
        </p>
        {/* 切れている相手には取り消しが伝わらない */}
        {lost && <p className="m-0">相手の PC でも取り消してください</p>}
        {revoke.isError && <ErrorText>{errorMessage(revoke.error)}</ErrorText>}
      </div>
    </Dialog>
  );
}
