import { errorMessage, type RemoteView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorText } from "../../ui/ErrorText";
import { useSetRemoteSend } from "./useRemote";

type Props = {
  peer: RemoteView["peers"][number];
  onClose: () => void;
};

// 許すと相手がこの PC でコマンドを動かせるので、先に確かめる
export function AllowSendDialog({ peer, onClose }: Props) {
  const { change, changing } = useSetRemoteSend(peer.id);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="送信の許可"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {/* 待つ間に押しても保存は続くので、取りやめの言葉にしない */}
            {changing ? "閉じる" : "キャンセル"}
          </Button>
          <Button variant="primary" loading={changing} onClick={() => change.mutate(true, { onSuccess: onClose })}>
            許可する
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        {/* 名前は相手が決めた文字で、切れ目が無いこともあるので、途中で折り返す */}
        <p className="m-0 break-words">
          <span className="font-semibold">{peer.name}</span> からこの PC
          のエージェントに指示を送れるようにします。エージェントを通じて、この PC
          でコマンドを動かせます。コマンドは、この PC で確認を出さずに動くことがあります。自分の PC
          だけを許可してください
        </p>
        {/* 名前が同じ相手を取り違えないように、一覧の行と同じ形で出して見比べる */}
        <p className="m-0 text-xs text-ink-sub">確認番号 {peer.number}</p>
        {change.isError && <ErrorText>{errorMessage(change.error)}</ErrorText>}
      </div>
    </Dialog>
  );
}
