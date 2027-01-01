import { useCallback, useEffect, useState } from "react";
import { errorMessage, type RemoteView } from "../../api/client";
import { useRemoteEvents } from "../../app/useAgentEvents";
import { useWindowFocused } from "../../app/useWindowFocused";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ErrorText } from "../../ui/ErrorText";
import { useLayerOpened } from "../../ui/layers";
import { useCompositionWait } from "./useCompositionWait";
import { useAnswerRemote, useRemoteRequest } from "./useRemote";

// とっさのキーやクリックを受けない時間。窓が前にある間だけ数える
const guard = 1000;

// 窓が前にあるとみなすか。前に来たことを受け取れないと押せないままになるので、中を押されたら前にあるとみなす
function useFront() {
  const focused = useWindowFocused();
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    const back = () => setPressed(false);
    window.addEventListener("blur", back);
    return () => window.removeEventListener("blur", back);
  }, []);
  return { front: focused || pressed, press: () => setPressed(true) };
}

// この PC の許可を待つ相手がいれば、どの画面でも中央に出して、答えるまで後ろの操作を止める
export function RemoteRequest() {
  useRemoteEvents();
  const request = useRemoteRequest();
  const { waiting, holdFocus } = useCompositionWait(request !== null);
  // ほかのダイアログ、シート、メニューがあとから開くと手前を取られるので、描き直して戻す
  const [layer, setLayer] = useState(0);
  useLayerOpened(useCallback(() => setLayer((n) => n + 1), []));
  // 送ったかは、描き直しても残るようにここで持つ
  const answer = useAnswerRemote();
  const [sent, setSent] = useState<string | null>(null);

  if (!request || waiting) return null;
  return (
    <RequestDialog
      key={layer}
      request={request}
      holdFocus={holdFocus}
      sending={sent === request.id}
      error={answer.isError && answer.variables.id === request.id ? errorMessage(answer.error) : undefined}
      onAnswer={(approve) => {
        setSent(request.id);
        answer.mutate({ id: request.id, approve }, { onError: () => setSent(null) });
      }}
    />
  );
}

// 押せないボタンの上で押したことを親へ知らせないブラウザがあるので、押せない間は、押した先にしない
const unhittable = "disabled:pointer-events-none";

type Props = {
  request: NonNullable<RemoteView["request"]>;
  holdFocus: boolean;
  sending: boolean;
  error: string | undefined;
  onAnswer: (approve: boolean) => void;
};

// Enter で送る form は使わない。フォーカスは枠に置くので、枠の Enter と Space では何も起きない
function RequestDialog({ request, holdFocus, sending, error, onAnswer }: Props) {
  // 窓を前に出すためのクリックで許可しないように、後ろにある間は押せない
  const { front, press } = useFront();
  // 押せるようになった要求の id。出た時、窓が前に来た時、要求が入れ替わった時から数える
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (!front) return;
    const timer = setTimeout(() => setArmed(request.id), guard);
    return () => {
      clearTimeout(timer);
      setArmed(null);
    };
  }, [request.id, front]);
  const disabled = !front || armed !== request.id || sending;

  return (
    <Dialog
      blocking={{ holdFocus, onPointerDown: press }}
      title="別の PC が接続の許可を待っています"
      footer={
        <>
          <Button variant="secondary" className={unhittable} disabled={disabled} onClick={() => onAnswer(false)}>
            断る
          </Button>
          <Button variant="primary" className={unhittable} disabled={disabled} onClick={() => onAnswer(true)}>
            許可
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        {/* 名前は相手が決めた文字なので、ほかの行に見せかけられないように語を添える。長ければ名前だけを切り、全体は触れると出る */}
        <p className="m-0 flex">
          <span className="shrink-0 whitespace-pre">相手の名前: </span>
          <span title={request.name} className="min-w-0 truncate font-semibold">
            {request.name}
          </span>
        </p>
        <p className="m-0 font-mono">確認番号 {request.number}</p>
        <p className="m-0 text-xs text-ink-sub">
          20 桁すべてが相手の画面の番号と同じなら許可してください。90 秒たつと、断ったことになります
        </p>
        <p className="m-0 text-xs text-ink-sub">許可すると、互いのタスクと会話が見えます</p>
        {error && <ErrorText>{error}</ErrorText>}
      </div>
    </Dialog>
  );
}
