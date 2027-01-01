import { Pencil } from "lucide-react";
import type { Dispatch, ReactNode, Ref, SetStateAction } from "react";
import type { AgentView, ItemView } from "../../api/client";
import { Banner } from "../../ui/Banner";
import { cx } from "../../ui/cx";
import { IconButton } from "../../ui/IconButton";
import { Message } from "../../ui/Message";
import { agentLabel, appSender, appToUserSender, displayName, isLeadName } from "../workspace/agentStatus";
import { AttachmentList } from "./AttachmentList";
import { Markdown } from "./Markdown";
import { MessageEditor } from "./MessageEditor";
import { PermissionCard } from "./PermissionCard";
import { QuestionCard } from "./QuestionCard";
import { WorkGroup } from "./WorkGroup";

// 時刻(RFC 3339)を「10:43」にする
function clock(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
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

// 時系列の 1 項目
export function TimelineItem({
  agent,
  agents,
  item,
  focusRef,
  editing,
  refocusRef,
  onEditingChange,
}: TimelineItemProps) {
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
            item.rewritable &&
            !agent.closed && (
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
    case "unsupported":
      return (
        <Inset>
          <Banner tone="info">この版では表示できません</Banner>
        </Inset>
      );
    default:
      // 型の上では来ない。届いても何も出さない
      item.kind satisfies never;
      return null;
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
