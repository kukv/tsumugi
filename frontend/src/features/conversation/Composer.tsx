import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Square } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { type AgentView, errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { cx } from "../../ui/cx";
import { Spinner } from "../../ui/Spinner";
import { agentLabel } from "../workspace/agentStatus";

type Props = {
  agent: AgentView;
  // 書きかけの文。ターミナルで操作中は入力欄が消えるので、外側が持つ
  text: string;
  onTextChange: (text: string) => void;
};

const round =
  "flex size-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink";

// 閉じたダイアログは、元のボタンへフォーカスを戻す。それが済んでから移す
const focusDelay = 80;

// ほかの入力欄を使っているときと、ダイアログを開いているあいだは、フォーカスを奪わない
function canTakeFocus(): boolean {
  return !document.activeElement?.matches("input, textarea") && document.querySelector('[role="dialog"]') === null;
}

// 会話の入力欄。Enter で改行、⌘Enter で送信。作業中・返事待ちでも送れる
export function Composer({ agent, text, onTextChange }: Props) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const area = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();
  const send = useMutation({
    mutationFn: (body: string) => api.send(agent.id, body),
    onSuccess: () => {
      // 送れたときだけ空にする(失敗したら書いたものを残す)
      onTextChange("");
      void queryClient.invalidateQueries({ queryKey: ["timeline", agent.id] });
      void queryClient.invalidateQueries({ queryKey: ["tree"] });
    },
  });
  const stop = useMutation({
    mutationFn: () => api.interrupt(agent.id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });

  // 会話を開いたとき(ターミナルから戻したときも)、すぐ書けるようにする
  useEffect(() => {
    const timer = setTimeout(() => {
      if (canTakeFocus()) area.current?.focus();
    }, focusDelay);
    return () => clearTimeout(timer);
  }, []);

  // 待機中と停止中は、止めるものが無い。判定の正本は Go
  const active = agent.status !== "idle" && agent.status !== "stopped";
  const hasText = text.trim() !== "";
  const submit = () => {
    if (hasText && !send.isPending) send.mutate(text);
  };
  return (
    <form
      className="flex flex-col gap-1 rounded-[18px] border border-edge bg-surface-2 p-2 shadow-pane focus-within:border-ink/25"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {/* 書いた分だけ 220px まで伸ばす。同じ文を見えない形で重ね、その高さに欄を合わせる。
          字の大きさと余白は欄と同じにする。末尾の空白は、最後の改行を 1 行と数えるため */}
      <div
        data-text={`${text} `}
        className={cx(
          "grid grid-cols-1 after:invisible after:max-h-[220px] after:overflow-hidden after:content-[attr(data-text)] after:[grid-area:1/1]",
          "after:px-2.5 after:py-1.5 after:text-sm after:leading-relaxed after:break-words after:whitespace-pre-wrap",
        )}
      >
        <textarea
          ref={area}
          rows={1}
          aria-label={`あなたとして ${agentLabel(agent)} に送る`}
          aria-invalid={send.isError ? true : undefined}
          aria-describedby={noteId}
          placeholder={`${agentLabel(agent)} に指示を書く`}
          value={text}
          className="min-w-0 resize-none bg-transparent px-2.5 py-1.5 text-sm leading-relaxed text-ink outline-none [grid-area:1/1] placeholder:text-ink-sub"
          onChange={(e) => {
            onTextChange(e.target.value);
            if (send.isError) send.reset();
          }}
          onKeyDown={(e) => {
            // 変換の確定の Enter では送らない(Safari は isComposing が偽で keyCode 229)
            if (e.key === "Enter" && e.metaKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              submit();
            }
          }}
        />
      </div>
      <div className="flex items-center gap-2 pl-2.5">
        <p
          id={noteId}
          role={send.isError ? "alert" : undefined}
          className={cx("m-0 min-w-0 flex-1 text-2xs break-words", send.isError ? "text-danger" : "text-ink-sub")}
        >
          {send.isError ? errorMessage(send.error) : "⌘Enter で送信"}
        </p>
        {active && (
          <button
            type="button"
            aria-label="止める"
            title="止める"
            aria-busy={stop.isPending ? true : undefined}
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
            className={cx(round, "bg-ink text-surface hover:bg-ink/85")}
          >
            {stop.isPending ? <Spinner decorative /> : <Square aria-hidden="true" className="size-3 fill-current" />}
          </button>
        )}
        {(!active || hasText) && (
          <button
            type="submit"
            aria-label="送信"
            title="送信 ⌘Enter"
            aria-busy={send.isPending ? true : undefined}
            disabled={!hasText || send.isPending}
            className={cx(round, "bg-accent text-on-accent hover:bg-accent/85 disabled:bg-hover disabled:text-ink-sub")}
          >
            {send.isPending ? (
              <Spinner decorative />
            ) : (
              <ArrowUp aria-hidden="true" className="size-[18px]" strokeWidth={2.2} />
            )}
          </button>
        )}
      </div>
    </form>
  );
}
