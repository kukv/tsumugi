import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { type AttachmentView, errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/cx";
import { AttachmentList } from "./AttachmentList";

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
  const { api } = useApp();
  const queryClient = useQueryClient();
  const noteId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(original);
  const rewrite = useMutation({
    mutationFn: (body: string) => api.rewrite(agentId, messageId, body),
    onSuccess: () => {
      onSent();
      void queryClient.invalidateQueries({ queryKey: ["timeline", agentId] });
      void queryClient.invalidateQueries({ queryKey: ["tree"] });
    },
  });
  const sending = rewrite.isPending;
  const canSend = (text.trim() !== "" || attachments.length > 0) && !sending;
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
      {/* 入力欄(Composer)と同じく、同じ文を見えない形で重ね、書いた分だけ伸ばす */}
      <div
        data-text={`${text} `}
        className={cx(
          "grid grid-cols-1 after:invisible after:max-h-[320px] after:overflow-hidden after:content-[attr(data-text)] after:[grid-area:1/1]",
          "after:px-2 after:py-1 after:text-sm after:leading-relaxed after:break-words after:whitespace-pre-wrap",
        )}
      >
        <textarea
          ref={box}
          rows={1}
          aria-label="発言"
          aria-invalid={rewrite.isError ? true : undefined}
          aria-describedby={noteId}
          readOnly={sending}
          value={text}
          className="min-w-0 resize-none bg-transparent px-2 py-1 text-sm leading-relaxed text-ink outline-none [grid-area:1/1]"
          onChange={(e) => {
            setText(e.target.value);
            if (rewrite.isError) rewrite.reset();
          }}
          onKeyDown={(e) => {
            // 変換中のキーは使わない(Safari は isComposing が偽で keyCode 229)
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              if (!sending) onCancel();
            }
          }}
        />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 pl-2">
        <div className="min-w-0 flex-1 text-2xs break-words text-ink-sub">
          <p id={noteId} className="m-0">
            以降のやり取りは取り消されます。変更済みのファイルは元に戻りません。
          </p>
          {rewrite.isError && (
            <p role="alert" className="m-0 text-danger">
              {errorMessage(rewrite.error)}
            </p>
          )}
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
