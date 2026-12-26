import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Square } from "lucide-react";
import { type RefObject, useEffect, useId, useState } from "react";
import { type AgentView, type CommandView, errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { cx } from "../../ui/cx";
import { Spinner } from "../../ui/Spinner";
import { agentLabel } from "../workspace/agentStatus";
import { matchCommands, slashQuery } from "./slashCommands";
import { SlashSuggestions, suggestionId } from "./SlashSuggestions";

type Props = {
  agent: AgentView;
  // 書きかけの文。会話を移っても残るよう、外側が持つ
  text: string;
  onTextChange: (text: string) => void;
  // 送れたとき。送った文を渡す(返事を待つあいだに、欄の文は変わっていることがある)
  onSent: (text: string) => void;
  inputRef: RefObject<HTMLTextAreaElement>;
};

const round =
  "flex size-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink";

// 閉じたダイアログは、元のボタンへフォーカスを戻す。それが済んでから移す
const focusDelay = 80;

// ほかの入力欄を使っているときと、通知から開いた確認にフォーカスがあるとき、ダイアログを開いているあいだは、フォーカスを奪わない
function canTakeFocus(): boolean {
  return (
    !document.activeElement?.matches("input, textarea, [data-request]") &&
    document.querySelector('[role="dialog"]') === null
  );
}

// 会話の入力欄。Enter で送信、Shift+Enter で改行(macOS と Windows で同じ)。作業中・返事待ちでも送れる
export function Composer({ agent, text, onTextChange, onSent, inputRef }: Props) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const noteId = useId();
  const listId = useId();
  const sendKey = ["send", agent.id];
  const send = useMutation({
    mutationKey: sendKey,
    mutationFn: (body: string) => api.send(agent.id, body),
    onSuccess: (_, body) => {
      onSent(body);
      void queryClient.invalidateQueries({ queryKey: ["timeline", agent.id] });
      void queryClient.invalidateQueries({ queryKey: ["tree"] });
    },
  });
  // 書きかけは会話を移って戻っても残るので、移る前に送った返事を待っているかも見る(同じ文を 2 回送らない)
  const sending = useIsMutating({ mutationKey: sendKey }) > 0;
  const stop = useMutation({
    mutationFn: () => api.interrupt(agent.id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  });

  // 会話を開いたとき、すぐ書けるようにする
  useEffect(() => {
    const timer = setTimeout(() => {
      if (canTakeFocus()) inputRef.current?.focus();
    }, focusDelay);
    return () => clearTimeout(timer);
  }, [inputRef]);

  // / で始めてコマンド名を打っているあいだ、候補を出す。Esc で閉じたら、文が変わるまで出さない
  const query = slashQuery(text);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const open = query !== null && dismissed !== text;
  // 開くたびに取り直す。取得中・失敗のときは何も出さない
  const commands = useQuery({
    queryKey: ["commands", agent.id],
    queryFn: () => api.commands(agent.id),
    enabled: open,
    staleTime: 0,
  });
  const matches = open && query !== null && commands.data ? matchCommands(commands.data, query) : [];
  const showing = matches.length > 0;
  // 選択中の位置。絞り込みが変わったら先頭に戻す
  const [cursor, setCursor] = useState({ query, index: 0 });
  const selected = cursor.query === query ? Math.min(cursor.index, matches.length - 1) : 0;
  const move = (by: number) => setCursor({ query, index: Math.max(0, Math.min(matches.length - 1, selected + by)) });

  const change = (next: string) => {
    onTextChange(next);
    setDismissed(null);
    if (send.isError) send.reset();
  };
  // 名前の後ろに空白を入れるので、候補は閉じる
  const pick = (command: CommandView) => change(`/${command.name} `);

  // 待機中と停止中は、止めるものが無い。判定の正本はバックエンド
  const active = agent.status !== "idle" && agent.status !== "stopped";
  const hasText = text.trim() !== "";
  const submit = () => {
    if (hasText && !sending) send.mutate(text);
  };
  return (
    <form
      className="relative flex flex-col gap-1 rounded-[18px] border border-edge bg-surface-2 p-2 shadow-pane focus-within:border-ink/25"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {showing && <SlashSuggestions id={listId} commands={matches} selected={selected} onPick={pick} />}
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
          ref={inputRef}
          rows={1}
          aria-label={`あなたとして ${agentLabel(agent)} に送る`}
          aria-invalid={send.isError ? true : undefined}
          aria-describedby={noteId}
          aria-controls={showing ? listId : undefined}
          aria-activedescendant={showing ? suggestionId(listId, selected) : undefined}
          placeholder={`${agentLabel(agent)} に指示を書く`}
          value={text}
          className="min-w-0 resize-none bg-transparent px-2.5 py-1.5 text-sm leading-relaxed text-ink outline-none [grid-area:1/1] placeholder:text-ink-sub"
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            // 変換中のキーは送信にも候補の操作にも使わない(Safari は isComposing が偽で keyCode 229)
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            // 送るのも候補を選ぶのも、修飾キーの無い Enter だけ。修飾キーの付いた Enter(Shift+Enter の改行など)は既定の動きに任せる
            const plainEnter = e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
            if (!showing) {
              if (plainEnter) {
                e.preventDefault();
                submit();
              }
              return;
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              move(e.key === "ArrowDown" ? 1 : -1);
            } else if (plainEnter || (e.key === "Tab" && !e.shiftKey)) {
              // 候補が出ているあいだの Enter は送らずに候補を選ぶ。Shift+Tab はフォーカスを戻すのに残す
              e.preventDefault();
              pick(matches[selected]);
            } else if (e.key === "Escape") {
              e.preventDefault();
              setDismissed(text);
            }
          }}
        />
      </div>
      <div className="flex items-center gap-2 pl-2.5">
        <div id={noteId} className="min-w-0 flex-1 text-2xs break-words text-ink-sub">
          {!send.isError && <p className="m-0">Enter で送信</p>}
          {/* 前からある要素に role を付け足すと読み上げないことがあるので、別の要素として差し込む */}
          {send.isError && (
            <p role="alert" className="m-0 text-danger">
              {errorMessage(send.error)}
            </p>
          )}
        </div>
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
            title="送信 Enter"
            aria-busy={sending ? true : undefined}
            disabled={!hasText || sending}
            className={cx(round, "bg-accent text-on-accent hover:bg-accent/85 disabled:bg-hover disabled:text-ink-sub")}
          >
            {sending ? (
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
