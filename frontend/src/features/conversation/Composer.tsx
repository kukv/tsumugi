import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Plus, Square } from "lucide-react";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { type AgentView, type CommandView, errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { cx } from "../../ui/cx";
import { IconButton } from "../../ui/IconButton";
import { Spinner } from "../../ui/Spinner";
import { agentLabel } from "../workspace/agentStatus";
import { attach, discard, filesOf, pastesFiles } from "./attach";
import { AttachmentList } from "./AttachmentList";
import { type DraftFile, type Drafts, useDraft, useDraftFiles } from "./drafts";
import { ModelPicker } from "./ModelPicker";
import { matchCommands, slashQuery } from "./slashCommands";
import { SlashSuggestions, suggestionId } from "./SlashSuggestions";

type Props = {
  agent: AgentView;
  // エージェントのタスク(モデルとエフォートを持つ)
  task: TaskView;
  // 書きかけの文と添付。会話を移っても残るよう、外側が持つ
  drafts: Drafts;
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
export function Composer({ agent, task, drafts, inputRef }: Props) {
  const { api } = useApp();
  const text = useDraft(drafts, agent.id);
  const files = useDraftFiles(drafts, agent.id);
  const queryClient = useQueryClient();
  const noteId = useId();
  const listId = useId();
  const sendKey = ["send", agent.id];
  const send = useMutation({
    mutationKey: sendKey,
    mutationFn: (draft: { text: string; files: DraftFile[] }) =>
      api.send(
        agent.id,
        // 添付だけなら、空白だけの文は送らない
        draft.text.trim() === "" ? "" : draft.text,
        draft.files.flatMap((f) => (f.view ? [f.view.id] : [])),
      ),
    onSuccess: (_, draft) => {
      // 送ったものだけを消す(返事を待つあいだに、欄の文と添付は変わっていることがある)
      drafts.clearSent(agent.id, draft.text, draft.files);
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
    drafts.set(agent.id, next);
    setDismissed(null);
    if (send.isError) send.reset();
  };
  // 名前の後ろに空白を入れるので、候補は閉じる
  const pick = (command: CommandView) => change(`/${command.name} `);

  // 待機中と停止中は、止めるものが無い。判定の正本はバックエンド
  const active = agent.status !== "idle" && agent.status !== "stopped";
  const hasContent = text.trim() !== "" || files.length > 0;
  // 添付のコピーを置き終わるまでは送れない
  const ready = hasContent && files.every((f) => f.view !== null) && !sending;
  const submit = () => {
    if (ready) send.mutate({ text, files });
  };

  const picker = useRef<HTMLInputElement>(null);
  const addFiles = (added: File[]) => {
    if (send.isError) send.reset();
    void attach(api, drafts, agent.id, added, showNotice);
  };
  const addFrom = (data: DataTransfer) => {
    const { files: added, folders } = filesOf(data);
    if (folders) showNotice("フォルダは添付できません");
    if (added.length > 0) addFiles(added);
  };
  const removeFile = (key: string) => {
    if (send.isError) send.reset();
    const view = files.find((f) => f.key === key)?.view;
    drafts.removeFile(agent.id, key);
    if (view) discard(api, agent.id, view.id);
    inputRef.current?.focus();
  };
  // ファイルを入力欄の上に運んでいるか
  const [dragging, setDragging] = useState(false);
  return (
    <form
      className={cx(
        "relative flex flex-col gap-1 rounded-[18px] border bg-surface-2 p-2 shadow-pane",
        dragging ? "border-accent-ink" : "border-edge focus-within:border-ink/25",
      )}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        // 中の要素へ移っただけのときは外さない
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        setDragging(false);
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        addFrom(e.dataTransfer);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {showing && <SlashSuggestions id={listId} commands={matches} selected={selected} onPick={pick} />}
      {files.length > 0 && (
        <div className="max-h-[180px] overflow-y-auto px-1 pt-1">
          <AttachmentList agentId={agent.id} items={files} onRemove={removeFile} locked={sending} />
        </div>
      )}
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
          aria-label={`あなたとして ${agentLabel(agent)} に送信`}
          aria-invalid={send.isError ? true : undefined}
          aria-describedby={noteId}
          aria-controls={showing ? listId : undefined}
          aria-activedescendant={showing ? suggestionId(listId, selected) : undefined}
          placeholder={`${agentLabel(agent)} への指示を入力`}
          value={text}
          className="min-w-0 resize-none bg-transparent px-2.5 py-1.5 text-sm leading-relaxed text-ink outline-none [grid-area:1/1] placeholder:text-ink-sub"
          onChange={(e) => change(e.target.value)}
          onPaste={(e) => {
            if (!pastesFiles(e.clipboardData)) return;
            e.preventDefault();
            addFrom(e.clipboardData);
          }}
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
      <div className="flex items-center gap-2 pl-1">
        <IconButton
          label="ファイルを添付"
          title="ファイルを添付"
          icon={<Plus aria-hidden="true" className="size-4" strokeWidth={1.8} />}
          onClick={() => picker.current?.click()}
        />
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          data-testid="file-picker"
          onChange={(e) => {
            const added = Array.from(e.target.files ?? []);
            // 同じファイルをもう一度選べるようにする
            e.target.value = "";
            if (added.length > 0) addFiles(added);
          }}
        />
        <div id={noteId} className="min-w-0 flex-1 text-2xs break-words text-ink-sub">
          {!send.isError && <p className="m-0">Enter で送信</p>}
          {/* 前からある要素に role を付け足すと読み上げないことがあるので、別の要素として差し込む */}
          {send.isError && (
            <p role="alert" className="m-0 text-danger">
              {errorMessage(send.error)}
            </p>
          )}
        </div>
        <ModelPicker task={task} agentId={agent.id} />
        {active && (
          <button
            type="button"
            aria-label="停止"
            title="停止"
            aria-busy={stop.isPending ? true : undefined}
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
            className={cx(round, "bg-ink text-surface hover:bg-ink/85")}
          >
            {stop.isPending ? <Spinner decorative /> : <Square aria-hidden="true" className="size-3 fill-current" />}
          </button>
        )}
        {(!active || hasContent) && (
          <button
            type="submit"
            aria-label="送信"
            title="送信 Enter"
            aria-busy={sending ? true : undefined}
            disabled={!ready}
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
