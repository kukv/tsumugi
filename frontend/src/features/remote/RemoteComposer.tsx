import { ArrowUp } from "lucide-react";
import { useId } from "react";
import { ErrorText } from "../../ui/ErrorText";
import { GrowingTextArea } from "../../ui/GrowingTextArea";
import { isComposing, isPlainEnter } from "../../ui/keys";
import { Spinner } from "../../ui/Spinner";
import { pastesFiles } from "../conversation/attach";
import { type RemoteDrafts, type SendResult, useRemoteDraft } from "./remoteDrafts";
import { useSendRemote } from "./useSendRemote";

// 判定の正本はバックエンドの domain/remote/protocol.ts。同じ 1 行を置き、layers.test.ts がずれを確かめる
const visible = /[^\p{White_Space}\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800\ufff9-\ufffb]/u;
const maxSendLength = 10_000;

type Props = {
  peerId: string;
  peerName: string;
  agentId: string;
  agentLabel: string;
  drafts: RemoteDrafts;
};

// 相手の会話の入力欄。添付、コマンドの候補、モデル、停止は無い。開いてもフォーカスは移さない
export function RemoteComposer({ peerId, peerName, agentId, agentLabel, drafts }: Props) {
  const { key, send } = useSendRemote(drafts, peerId, agentId);
  const { text, sending, result } = useRemoteDraft(drafts, key);
  const noteId = useId();
  const tooLong = [...text].length > maxSendLength;
  const ready = visible.test(text) && !tooLong && !sending;
  const submit = () => {
    if (ready) send();
  };
  return (
    <form
      className="flex items-end gap-2 rounded-[18px] border border-edge bg-surface-2 p-2 shadow-pane focus-within:border-ink/25"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="min-w-0 flex-1">
        <GrowingTextArea
          size="md"
          aria-label={`${peerName} の ${agentLabel} に送信`}
          aria-invalid={tooLong || result?.kind === "failed" ? true : undefined}
          aria-describedby={noteId}
          placeholder={`${agentLabel} への指示を入力`}
          value={text}
          onChange={(e) => drafts.write(key, e.target.value)}
          // ファイルは送れない。Finder でコピーしたファイルの名前が、文として入らないようにする
          onPaste={(e) => {
            if (pastesFiles(e.clipboardData)) e.preventDefault();
          }}
          onKeyDown={(e) => {
            if (isComposing(e.nativeEvent) || !isPlainEnter(e)) return;
            e.preventDefault();
            submit();
          }}
        />
        <div id={noteId} className="px-2.5 text-2xs break-words text-ink-sub">
          {tooLong && <ErrorText size="2xs">10,000 文字以内で入力してください</ErrorText>}
          {result && <Result result={result} />}
        </div>
      </div>
      <button
        type="submit"
        aria-label="送信"
        title="送信 Enter"
        aria-busy={sending ? true : undefined}
        disabled={!ready}
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent hover:bg-accent/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink disabled:cursor-not-allowed disabled:bg-hover disabled:text-ink-sub"
      >
        {sending ? <Spinner decorative /> : <ArrowUp aria-hidden="true" className="size-[18px]" strokeWidth={2.2} />}
      </button>
    </form>
  );
}

// 前からある要素に role を付け足すと読み上げないことがあるので、別の要素として差し込む
function Result({ result }: { result: SendResult }) {
  switch (result.kind) {
    case "sent":
      return (
        <p role="status" className="m-0">
          送信済み
        </p>
      );
    case "unknown":
      return (
        <ErrorText size="2xs">
          届いたか分かりません。会話を確かめ、届いていなければ、もう一度送信してください。会話にあるのに返事が無ければ、文を変えて送信してください
        </ErrorText>
      );
    case "failed":
      return <ErrorText size="2xs">{result.message}</ErrorText>;
    default:
      result satisfies never;
      return null;
  }
}
