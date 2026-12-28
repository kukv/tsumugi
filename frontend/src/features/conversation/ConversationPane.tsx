import { Pencil } from "lucide-react";
import {
  type Dispatch,
  memo,
  type ReactNode,
  type Ref,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import { type AgentView, errorMessage, type ItemView, type TaskView } from "../../api/client";
import { Banner } from "../../ui/Banner";
import { cx } from "../../ui/cx";
import { ErrorState } from "../../ui/ErrorState";
import { IconButton } from "../../ui/IconButton";
import { Message } from "../../ui/Message";
import { Spinner } from "../../ui/Spinner";
import { agentLabel, appSender, appToUserSender, displayName, isLeadName } from "../workspace/agentStatus";
import { AttachmentList } from "./AttachmentList";
import { Composer } from "./Composer";
import type { Drafts } from "./drafts";
import { Markdown } from "./Markdown";
import { MessageEditor } from "./MessageEditor";
import { PermissionCard } from "./PermissionCard";
import { QuestionCard } from "./QuestionCard";
import { useTimeline } from "./useTimeline";
import { WorkGroup } from "./WorkGroup";

// 時系列と入力欄を収める中央の列
const column = "mx-auto w-full max-w-[780px] px-6";

type FocusRequest = {
  // 通知から開いたときに、そこまで送ってフォーカスを置く確認の requestId
  focusRequestId?: string | null;
  // 送ったあとに呼ぶ。呼ばれた側は focusRequestId を null に戻す
  onFocused?: () => void;
  // ダイアログやメニューを開いているか。開いていれば送るだけで、フォーカスは置かない
  dialogOpen?: boolean;
};

type Props = {
  agent: AgentView;
  // エージェントのタスク
  task: TaskView;
  // 書きかけの文と添付。会話を移っても残るよう、外側が持つ
  drafts: Drafts;
  composerRef: RefObject<HTMLTextAreaElement>;
} & FocusRequest;

// 選んだエージェントとの会話。上に時系列、下に入力欄
export function ConversationPane({ agent, task, drafts, composerRef, ...focus }: Props) {
  return (
    <section aria-label="会話" className="flex min-h-0 flex-1 flex-col">
      <Timeline agent={agent} agents={task.agents} {...focus} />
      <div className={cx(column, "shrink-0 pb-5")}>
        <Composer agent={agent} task={task} drafts={drafts} inputRef={composerRef} />
      </div>
    </section>
  );
}

// 時刻(RFC 3339)を「10:43」にする
function clock(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}

// バックエンドが組んだ項目をそのまま上から並べる。1 文字書くたびに会話の全体(Markdown)を描き直さないよう memo にする
const Timeline = memo(function Timeline({
  agent,
  agents,
  ...focus
}: { agent: AgentView; agents: AgentView[] } & FocusRequest) {
  const timeline = useTimeline(agent.id);
  const focusTarget = useRef<HTMLDivElement>(null);
  // 編集している発言の ID。開ける欄は 1 つ。会話を移ると、この部品ごと作り直されて閉じる
  const [editing, setEditing] = useState("");
  // キャンセルしたあと、「編集」にフォーカスを戻す発言の ID
  const refocusRef = useRef("");
  const { focusRequestId } = focus;
  if (timeline.isPending) {
    return (
      <Centered>
        <Spinner />
      </Centered>
    );
  }
  // 編集の欄を開いているあいだは、取り直しに失敗しても時系列を出し続ける(欄を外すと、書きかけの文が消える)
  const isEditing = (item: ItemView) => item.role === "user" && item.messageId !== "" && item.messageId === editing;
  const editorOpen = timeline.data?.some(isEditing) ?? false;
  if (timeline.isError && !editorOpen) {
    return (
      <Centered>
        <ErrorState
          message={errorMessage(timeline.error)}
          onRetry={() => void timeline.refetch()}
          retrying={timeline.isFetching}
        />
      </Centered>
    );
  }
  if (!timeline.data || timeline.data.length === 0) {
    return (
      <Centered>
        <div className="flex flex-col items-center gap-1.5 text-center">
          <p className="m-0 text-lg font-semibold text-ink">{agentLabel(agent)} に何を頼みますか?</p>
          <p className="m-0 text-ui">下の入力欄から指示を送信すると始まります。</p>
        </div>
      </Centered>
    );
  }
  return (
    <Scroller
      items={timeline.data}
      fetching={timeline.isFetching}
      editorOpen={editorOpen}
      focusTarget={focusTarget}
      {...focus}
    >
      {timeline.data.map((item, i) => (
        // どの項目にもある ID は無く、書き直しのほかは後ろへ足されるだけなので、位置で区別する(開いた作業が取り直しで閉じない)
        <TimelineItem
          key={i}
          agent={agent}
          agents={agents}
          item={item}
          focusRef={focusRequestId && item.requestId === focusRequestId ? focusTarget : undefined}
          editing={isEditing(item)}
          refocusRef={refocusRef}
          onEditingChange={setEditing}
        />
      ))}
    </Scroller>
  );
});

type ScrollerProps = {
  items: ItemView[];
  // 時系列を取り直している途中か
  fetching: boolean;
  // 発言の編集の欄を開いているか。開いているあいだは、項目が増えても動かさない(欄が画面の外へ出る)
  editorOpen: boolean;
  // focusRequestId の確認の枠。時系列に無ければ空
  focusTarget: RefObject<HTMLDivElement>;
  children: ReactNode;
} & FocusRequest;

// 時系列をスクロールする欄。項目が増えたらいちばん下を見せる。
// 入力欄が伸びて欄が縮んだときは、いちばん下を見ていたときだけ下端に付いて行く
function Scroller({
  items,
  fetching,
  editorOpen,
  focusTarget,
  focusRequestId,
  onFocused,
  dialogOpen,
  children,
}: ScrollerProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const count = items.length;
  const scrolledCount = useRef(0);

  // 通知の確認へ送るあいだは動かさない。focusRequestId が null に戻っただけでも動かさないよう、件数が変わったときだけにする
  useEffect(() => {
    if (scrolledCount.current === count) return;
    scrolledCount.current = count;
    const el = scroller.current;
    if (el && !focusRequestId && !editorOpen) el.scrollTop = el.scrollHeight;
  }, [count, focusRequestId, editorOpen]);

  // 通知の確認が時系列に出たら、そこまで送る。まだ無ければ、取り直して出るまで待つ。
  // 取り直しの途中(キャッシュを出しているあいだ)は送らない。先に指定を捨てると、取り直しで増えた分を見ていちばん下へ飛ぶ
  useEffect(() => {
    const el = focusTarget.current;
    if (!focusRequestId || !el || fetching) return;
    el.scrollIntoView({ block: "center" });
    // ダイアログの裏へフォーカスを移すと、ダイアログが引き戻すときに入力欄の文をまるごと選び、続きを打つと消えてしまう
    if (!dialogOpen) el.focus({ preventScroll: true });
    onFocused?.();
  }, [focusRequestId, onFocused, dialogOpen, items, fetching, focusTarget]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      // 縮んでも scrollTop は変わらないので、縮む前の高さで、下端にいたかを見る(2px は端数の丸め)
      if (el.scrollHeight - el.scrollTop - height <= 2) el.scrollTop = el.scrollHeight;
      height = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
      <div className={cx(column, "flex flex-col gap-4 pt-6 pb-8")}>{children}</div>
    </div>
  );
}

// 時系列の代わりに、真ん中に出すもの(読み込み中、失敗、やり取りが無い)
function Centered({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-ink-sub">{children}</div>;
}

type Sender = { author: string; to?: string; tone: "user" | "lead" | "agent" };

// メッセージの送り手と宛先の表示。user は from(空ならあなた)、assistant はこの会話の持ち主。
// 宛先は、エージェントが ws_msg で送った文(assistant)にだけ付ける
function sender(agent: AgentView, agents: AgentView[], item: ItemView): Sender {
  if (item.role !== "user") {
    const to = item.to === "" ? undefined : displayName(item.to, agents);
    return { author: agentLabel(agent), to, tone: agent.role === "lead" ? "lead" : "agent" };
  }
  if (item.from === "") return { author: "あなた", tone: "user" };
  return { author: displayName(item.from, agents), tone: isLeadName(item.from) ? "lead" : "agent" };
}

// 左の発言の吹き出しに左端をそろえる(頭文字の 26px と間の 12px)
function Inset({ children }: { children: ReactNode }) {
  return <div className="ml-[38px]">{children}</div>;
}

// 返事を求める項目(許可確認と質問)を包む枠。通知から開いたときにフォーカスを置く。
// data-request は、入力欄(Composer)がここからフォーカスを奪わないための目印
function Request({ focusRef, children }: { focusRef?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <Inset>
      <div
        ref={focusRef}
        tabIndex={-1}
        data-request=""
        className="rounded-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink"
      >
        {children}
      </div>
    </Inset>
  );
}

type TimelineItemProps = {
  agent: AgentView;
  // 同じタスクのエージェント。送り手と宛先を表示名にするために使う
  agents: AgentView[];
  item: ItemView;
  focusRef?: Ref<HTMLDivElement>;
  // この発言を編集しているか
  editing: boolean;
  refocusRef: { current: string };
  // 編集を始める発言の ID。空なら閉じる
  onEditingChange: Dispatch<SetStateAction<string>>;
};

function TimelineItem({ agent, agents, item, focusRef, editing, refocusRef, onEditingChange }: TimelineItemProps) {
  switch (item.kind) {
    case "message": {
      // アプリからの知らせは人の発言でないので、吹き出しにせず案内で出す
      if (item.role === "user" && item.from === appSender) {
        return (
          <Inset>
            <Banner tone="info">
              {/* 本文はエージェントに宛てた文(ws_msg など)なので、利用者が誰宛てか分かるよう先に書く */}
              <p className="mb-1 font-semibold">アプリからエージェントへの通知</p>
              <Markdown source={item.text} />
            </Banner>
          </Inset>
        );
      }
      if (item.role === "user" && item.from === appToUserSender) {
        return (
          <Inset>
            <Banner tone="info">{item.text}</Banner>
          </Inset>
        );
      }
      if (editing) {
        return (
          <MessageEditor
            agentId={agent.id}
            messageId={item.messageId}
            text={item.text}
            attachments={item.attachments}
            // 送信中に別の発言の編集を開いていたら、そちらは閉じない
            onSent={() => onEditingChange((cur) => (cur === item.messageId ? "" : cur))}
            onCancel={() => {
              refocusRef.current = item.messageId;
              onEditingChange("");
            }}
          />
        );
      }
      const { author, to, tone } = sender(agent, agents, item);
      return (
        <Message
          author={author}
          to={to}
          initial={author.charAt(0).toUpperCase()}
          tone={tone}
          // 左右はバックエンドが決める(会話の持ち主へ送った側の発言が右)
          side={item.outgoing ? "right" : "left"}
          time={clock(item.at)}
          // ws_msg で送れなかった理由(バックエンドが決める。送れたか、結果がまだなら空)
          failure={item.failure || undefined}
          action={
            item.rewritable && (
              <IconButton
                label="編集"
                title="編集"
                icon={<Pencil aria-hidden="true" className="size-3.5" />}
                ref={(el) => {
                  if (!el || refocusRef.current !== item.messageId) return;
                  refocusRef.current = "";
                  el.focus();
                }}
                onClick={() => onEditingChange(item.messageId)}
              />
            )
          }
        >
          {/* あなたの発言は書いたまま。エージェントとリードの文は Markdown で書かれるので描く */}
          {item.role === "user" && item.from === "" ? item.text : <Markdown source={item.text} />}
          {item.attachments.length > 0 && (
            <div className={cx(item.text !== "" && "mt-2")}>
              <AttachmentList
                agentId={agent.id}
                items={item.attachments.map((view) => ({ key: view.id, name: view.name, view }))}
              />
            </div>
          )}
        </Message>
      );
    }
    case "work":
      return (
        <Inset>
          <WorkGroup tools={item.tools.map((t) => (t.peer === "" ? t : { ...t, peer: displayName(t.peer, agents) }))} />
        </Inset>
      );
    case "permission":
      return (
        <Request focusRef={focusRef}>
          <PermissionCard agentId={agent.id} item={item} />
        </Request>
      );
    case "question":
      return (
        <Request focusRef={focusRef}>
          <QuestionCard agentId={agent.id} item={item} />
        </Request>
      );
    case "error":
      return (
        <Inset>
          <Banner tone="danger">{item.text}</Banner>
        </Inset>
      );
    case "compacted":
      // 圧縮のあとも、次の応答までは戻る先が無いので編集できない
      return <Divider>会話が圧縮されました。次の応答より前の発言は編集できません。</Divider>;
    case "cleared":
      return <Divider>会話がクリアされました。これより前のやり取りは、エージェントに引き継がれません。</Divider>;
    default: {
      const unknown: never = item.kind;
      // 型の上では来ない。届いても何も出さない
      void unknown;
      return null;
    }
  }
}

// Divider は、会話の流れの区切り(圧縮、クリア)を線と 1 行の文で出す。
function Divider({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 flex items-center gap-3 text-xs text-ink-sub before:h-px before:min-w-4 before:flex-1 before:bg-line after:h-px after:min-w-4 after:flex-1 after:bg-line">
      {children}
    </p>
  );
}
