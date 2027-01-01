import { useId, useState } from "react";
import { errorMessage, type RemoteView } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorText } from "../../ui/ErrorText";
import { TextField } from "../../ui/TextField";
import { useChangeRemoteAddress } from "./useRemote";

type Props = {
  // この PC がコードを入れた相手
  peer: RemoteView["peers"][number] & { address: string };
  onClose: () => void;
};

// 覚えた相手のアドレスだけを直す。欄は開いたときの値(返事を待っていれば、送った値)で始め、開いている間は読み直しでも変えない
export function AddressDialog({ peer, onClose }: Props) {
  const formId = useId();
  const { change, changing, sending } = useChangeRemoteAddress(peer.id);
  const [address, setAddress] = useState(sending ?? peer.address);
  const ready = address.trim() !== "";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="アドレスの変更"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={!ready} loading={changing}>
            変更
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || changing) return;
          change.mutate(address, { onSuccess: onClose });
        }}
      >
        {/* 名前は相手が決めた文字で、切れ目が無いこともあるので、途中で折り返す */}
        <p className="m-0 font-semibold break-words">{peer.name}</p>
        <TextField
          label="アドレス"
          data-autofocus
          autoComplete="off"
          spellCheck={false}
          readOnly={changing}
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            // 欄を変えたら、前の失敗は消す
            if (change.isError) change.reset();
          }}
        />
        {peer.connected && <p className="m-0">今の接続はそのままで、次につなぐときから使います</p>}
        {change.isError && <ErrorText>{errorMessage(change.error)}</ErrorText>}
      </form>
    </Dialog>
  );
}
