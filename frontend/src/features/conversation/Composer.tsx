import { ArrowUp, Plus, Square } from "lucide-react";
import { type RefObject, useEffect, useId, useRef } from "react";
import { type AgentView, errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { cx } from "../../ui/cx";
import { ErrorText } from "../../ui/ErrorText";
import { GrowingTextArea } from "../../ui/GrowingTextArea";
import { IconButton } from "../../ui/IconButton";
import { isComposing, isPlainEnter } from "../../ui/keys";
import { Spinner } from "../../ui/Spinner";
import { agentLabel } from "../workspace/agentStatus";
import { AttachmentList } from "./AttachmentList";
import { type Drafts, useDraft } from "./drafts";
import { ModelPicker } from "./ModelPicker";
import { SlashSuggestions, suggestionId } from "./SlashSuggestions";
import { useAttachments } from "./useAttachments";
import { useInterrupt, useSend, useSending } from "./useConversationActions";
import { useSlashCommands } from "./useSlashCommands";

type Props = {
  agent: AgentView;
  // エージェントのタスク(モデルとエフォートを持つ)
  task: TaskView;
  // 書きかけの文と添付。会話を移っても残るよう、外側が持つ
  drafts: Drafts;
  inputRef: RefObject<HTMLTextAreaElement | null>;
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
  // 切れているあいだも書き続けられる。送信と添付だけを止める
  const { online } = useApp();
  const text = useDraft(drafts, agent.id);
  const noteId = useId();
  const listId = useId();
  const send = useSend(agent.id, drafts);
  const sending = useSending(agent.id);
  const stop = useInterrupt(agent.id);

  // 会話を開いたとき、すぐ書けるようにする
  useEffect(() => {
    const timer = setTimeout(() => {
      if (canTakeFocus()) inputRef.current?.focus();
    }, focusDelay);
    return () => clearTimeout(timer);
  }, [inputRef]);

  // 書き直したら、前の失敗の理由は消す
  const clearError = () => {
    if (send.isError) send.reset();
  };
  const setText = (next: string) => {
    drafts.set(agent.id, next);
    clearError();
  };
  const slash = useSlashCommands(agent.id, text, setText);
  const attachments = useAttachments(agent.id, drafts, clearError);
  const { files } = attachments;

  // 待機中と停止中は、止めるものが無い。判定の正本はバックエンド
  const active = agent.status !== "idle" && agent.status !== "stopped";
  const hasContent = text.trim() !== "" || files.length > 0;
  // 添付のコピーを置き終わるまでは送れない
  const ready = hasContent && files.every((f) => f.view !== null) && !sending && online;
  const submit = () => {
    if (ready) send.mutate({ text, files });
  };

  const picker = useRef<HTMLInputElement>(null);
  return (
    <form
      className={cx(
        "relative flex flex-col gap-1 rounded-[18px] border bg-surface-2 p-2 shadow-pane",
        attachments.dragging ? "border-accent-ink" : "border-edge focus-within:border-ink/25",
      )}
      {...attachments.dropHandlers}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {slash.showing && (
        <SlashSuggestions id={listId} commands={slash.matches} selected={slash.selected} onPick={slash.pick} />
      )}
      {files.length > 0 && (
        <div className="max-h-[180px] overflow-y-auto px-1 pt-1">
          <AttachmentList
            agentId={agent.id}
            items={files}
            onRemove={(key) => {
              attachments.remove(key);
              inputRef.current?.focus();
            }}
            locked={sending || !online}
          />
        </div>
      )}
      <GrowingTextArea
        ref={inputRef}
        size="md"
        aria-label={`あなたとして ${agentLabel(agent)} に送信`}
        aria-invalid={send.isError ? true : undefined}
        aria-describedby={noteId}
        aria-controls={slash.showing ? listId : undefined}
        aria-activedescendant={slash.showing ? suggestionId(listId, slash.selected) : undefined}
        placeholder={`${agentLabel(agent)} への指示を入力`}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          slash.onTextChange();
        }}
        onPaste={attachments.onPaste}
        onKeyDown={(e) => {
          // 変換中のキーは送信にも候補の操作にも使わない
          if (isComposing(e.nativeEvent) || slash.handleKey(e)) return;
          if (!isPlainEnter(e)) return;
          e.preventDefault();
          submit();
        }}
      />
      <div className="flex items-center gap-2 pl-1">
        <IconButton
          label="ファイルを添付"
          title="ファイルを添付"
          disabled={!online}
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
            attachments.add(added);
          }}
        />
        <div id={noteId} className="min-w-0 flex-1 text-2xs break-words text-ink-sub">
          {!send.isError && <p className="m-0">Enter で送信</p>}
          {/* 前からある要素に role を付け足すと読み上げないことがあるので、別の要素として差し込む */}
          {send.isError && <ErrorText size="2xs">{errorMessage(send.error)}</ErrorText>}
        </div>
        <ModelPicker task={task} agentId={agent.id} />
        {active && (
          <button
            type="button"
            aria-label="停止"
            title="停止"
            aria-busy={stop.isPending ? true : undefined}
            disabled={stop.isPending || !online}
            onClick={() => stop.mutate()}
            className={cx(round, online ? "bg-ink text-surface hover:bg-ink/85" : "bg-hover text-ink-sub")}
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
