import { ArrowUp, Plus, Square } from "lucide-react";
import { type RefObject, useEffect, useId, useRef } from "react";
import { type AgentView, errorMessage, type TaskView } from "../../api/client";
import { cx } from "../../ui/cx";
import { ErrorText } from "../../ui/ErrorText";
import { GrowingTextArea } from "../../ui/GrowingTextArea";
import { IconButton } from "../../ui/IconButton";
import { isComposing, isPlainEnter } from "../../ui/keys";
import { Spinner } from "../../ui/Spinner";
import { aiNames } from "../model/labels";
import { useSettings } from "../settings/useSettings";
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
  // エージェントのタスク(これから作るエージェント用の選択を持つ)
  task: TaskView;
  // 書きかけの文と添付。会話を移っても残るよう、外側が持つ
  drafts: Drafts;
  inputRef: RefObject<HTMLTextAreaElement>;
};

const round =
  "flex size-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink";

// 閉じたダイアログは、元のボタンへフォーカスを戻す。それが済んでから移す
const focusDelay = 80;

// ほかの入力欄を使っているときと、通知から開いた確認にフォーカスがあるとき、ダイアログかメニューを開いているあいだは、フォーカスを奪わない
function canTakeFocus(): boolean {
  return (
    !document.activeElement?.matches("input, textarea, [data-request]") &&
    document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') === null
  );
}

// 会話の入力欄。Enter で送信、Shift+Enter で改行(macOS と Windows で同じ)。作業中・返事待ちでも送れる
export function Composer({ agent, task, drafts, inputRef }: Props) {
  const text = useDraft(drafts, agent.id);
  const noteId = useId();
  const listId = useId();
  const send = useSend(agent.id, drafts);
  const sending = useSending(agent.id);
  const stop = useInterrupt(agent.id);
  // 判定の正本はバックエンド。設定を読めるまでは、送れるものとして扱う
  const { ai } = agent.choice;
  const aiOff = useSettings().data?.ai[ai].enabled === false;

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
  const ready = hasContent && !aiOff && files.every((f) => f.view !== null) && !sending;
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
            locked={sending}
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
          {!send.isError && (
            <p className="m-0">
              {aiOff
                ? `${aiNames[ai]} はオフです。設定でオンにする${agent.started ? "" : "か、ほかの AI を選ぶ"}と送れます`
                : "Enter で送信"}
            </p>
          )}
          {/* 前からある要素に role を付け足すと読み上げないことがあるので、別の要素として差し込む */}
          {send.isError && <ErrorText size="2xs">{errorMessage(send.error)}</ErrorText>}
        </div>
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
      <div
        role="group"
        aria-label="モデルの指定"
        className="flex flex-wrap items-center gap-1 border-t border-line pt-1"
      >
        <ModelPicker agent={agent} task={task} />
      </div>
    </form>
  );
}
