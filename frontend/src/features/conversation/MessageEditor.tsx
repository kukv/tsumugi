import { useEffect, useId, useRef, useState } from "react";
import { type AttachmentView, errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { ErrorText } from "../../ui/ErrorText";
import { GrowingTextArea } from "../../ui/GrowingTextArea";
import { isComposing, isPlainEnter } from "../../ui/keys";
import { AttachmentList } from "./AttachmentList";
import { useRewrite } from "./useConversationActions";

type Props = {
  agentId: string;
  messageId: string;
  // 元の文。書き始めたあとに変わっても、欄の文は変えない
  text: string;
  // 元の添付。そのまま引き継ぐので、足したり外したりはできない
  attachments: AttachmentView[];
  onSent: () => void;
  onCancel: () => void;
};

// 自分の発言を書き直す欄。吹き出しの代わりに出す。Enter で送信、Shift+Enter で改行、Esc でキャンセル
export function MessageEditor({ agentId, messageId, text: original, attachments, onSent, onCancel }: Props) {
  const { online } = useApp();
  const noteId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(original);
  const rewrite = useRewrite(agentId, messageId, onSent);
  const sending = rewrite.isPending;
  const canSend = (text.trim() !== "" || attachments.length > 0) && !sending && online;
  const submit = () => {
    if (canSend) rewrite.mutate(text);
  };

  // 開いたら、文の末尾から書き足せるようにする
  useEffect(() => {
    const el = box.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  return (
    <form
      aria-label="発言の編集"
      className="flex w-[78%] flex-col gap-2 self-end rounded-[16px] rounded-tr-[5px] border border-edge bg-surface-2 p-2 focus-within:border-ink/25"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {attachments.length > 0 && (
        <AttachmentList
          agentId={agentId}
          items={attachments.map((view) => ({ key: view.id, name: view.name, view }))}
        />
      )}
      <GrowingTextArea
        ref={box}
        size="lg"
        aria-label="発言"
        aria-invalid={rewrite.isError ? true : undefined}
        aria-describedby={noteId}
        readOnly={sending}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (rewrite.isError) rewrite.reset();
        }}
        onKeyDown={(e) => {
          if (isComposing(e.nativeEvent)) return;
          if (isPlainEnter(e)) {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            if (!sending) onCancel();
          }
        }}
      />
      <div className="flex flex-wrap items-center justify-end gap-2 pl-2">
        <div className="min-w-0 flex-1 text-2xs break-words text-ink-sub">
          <p id={noteId} className="m-0">
            以降のやり取りは取り消されます。変更済みのファイルは元に戻りません。
          </p>
          {rewrite.isError && <ErrorText size="2xs">{errorMessage(rewrite.error)}</ErrorText>}
        </div>
        <Button variant="secondary" size="sm" disabled={sending} onClick={onCancel}>
          キャンセル
        </Button>
        <Button variant="primary" size="sm" type="submit" loading={sending} disabled={!canSend}>
          送信
        </Button>
      </div>
    </form>
  );
}
