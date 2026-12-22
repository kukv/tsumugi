import { memo, type ReactNode, type RefObject, useEffect, useRef } from "react";
import { type AgentView, errorMessage, type ItemView } from "../../api/client";
import { Banner } from "../../ui/Banner";
import { cx } from "../../ui/cx";
import { ErrorState } from "../../ui/ErrorState";
import { Message } from "../../ui/Message";
import { Spinner } from "../../ui/Spinner";
import { agentLabel, appSender, displayName, orchestratorName } from "../workspace/agentStatus";
import { Composer } from "./Composer";
import { type Drafts, useDraft } from "./drafts";
import { Markdown } from "./Markdown";
import { PermissionCard } from "./PermissionCard";
import { QuestionCard } from "./QuestionCard";
import { TerminalBar } from "./TerminalBar";
import { useTimeline } from "./useTimeline";
import { WorkGroup } from "./WorkGroup";

// 時系列と入力欄を収める中央の列
const column = "mx-auto w-full max-w-[780px] px-6";

type Props = {
  agent: AgentView;
  // 書きかけの文。会話を移ったときも、ターミナルで操作中に入力欄が消えたときも残るよう、外側が持つ
  drafts: Drafts;
  composerRef: RefObject<HTMLTextAreaElement>;
};

// 選んだエージェントとの会話。上に時系列、下に入力欄(ターミナルで操作中は戻し方)
export function ConversationPane({ agent, drafts, composerRef }: Props) {
  const text = useDraft(drafts, agent.id);
  return (
    <section aria-label="会話" className="flex min-h-0 flex-1 flex-col">
      <Timeline agent={agent} />
      <div className={cx(column, "shrink-0 pb-5")}>
        {agent.status === "terminal" ? (
          <TerminalBar agent={agent} />
        ) : (
          <Composer
            agent={agent}
            text={text}
            onTextChange={(next) => drafts.set(agent.id, next)}
            onSent={(sent) => drafts.clearSent(agent.id, sent)}
            inputRef={composerRef}
          />
        )}
      </div>
    </section>
  );
}

// 時刻(RFC 3339)を「10:43」にする
function clock(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}

// Go が組んだ項目をそのまま上から並べる。1 文字書くたびに会話の全体(Markdown)を描き直さないよう memo にする
const Timeline = memo(function Timeline({ agent }: { agent: AgentView }) {
  const timeline = useTimeline(agent.id);
  if (timeline.isPending) {
    return (
      <Centered>
        <Spinner />
      </Centered>
    );
  }
  if (timeline.isError) {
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
  if (timeline.data.length === 0) {
    return (
      <Centered>
        <div className="flex flex-col items-center gap-1.5 text-center">
          <p className="m-0 text-lg font-semibold text-ink">{agentLabel(agent)} に何を頼みますか?</p>
          <p className="m-0 text-ui">下の入力欄から指示を送ると始まります。</p>
        </div>
      </Centered>
    );
  }
  return (
    <Scroller count={timeline.data.length}>
      {timeline.data.map((item, i) => (
        // 項目は ID を持たず、古い順に後ろへ足されるだけなので位置で区別する(開いた作業が取り直しで閉じない)
        <TimelineItem key={i} agent={agent} item={item} />
      ))}
    </Scroller>
  );
});

// 時系列をスクロールする欄。項目が増えたらいちばん下を見せる。
// 入力欄が伸びて欄が縮んだときは、いちばん下を見ていたときだけ下端に付いて行く
function Scroller({ count, children }: { count: number; children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count]);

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

type Sender = { author: string; to?: string; tone: "user" | "orchestrator" | "agent" };

// メッセージの送り手と宛先の表示。user は from(空ならあなた)、assistant はこの会話の持ち主。
// 宛先は、エージェントが ws_msg で送った文(assistant)にだけ付ける
function sender(agent: AgentView, item: ItemView): Sender {
  if (item.role !== "user") {
    const to = item.to === "" ? undefined : displayName(item.to);
    return { author: agentLabel(agent), to, tone: agent.role === "orchestrator" ? "orchestrator" : "agent" };
  }
  if (item.from === "") return { author: "あなた", tone: "user" };
  return { author: displayName(item.from), tone: item.from === orchestratorName ? "orchestrator" : "agent" };
}

// 左の発言の吹き出しに左端をそろえる(頭文字の 26px と間の 12px)
function Inset({ children }: { children: ReactNode }) {
  return <div className="ml-[38px]">{children}</div>;
}

function TimelineItem({ agent, item }: { agent: AgentView; item: ItemView }) {
  switch (item.kind) {
    case "message": {
      // アプリからの知らせは人の発言でないので、吹き出しにせず案内で出す
      if (item.role === "user" && item.from === appSender) {
        return (
          <Inset>
            <Banner tone="info">
              {/* 本文はエージェントに宛てた文(ws_msg など)なので、利用者が誰宛てか分かるよう先に書く */}
              <p className="mb-1 font-semibold">アプリからエージェントへの知らせ</p>
              <Markdown source={item.text} />
            </Banner>
          </Inset>
        );
      }
      const { author, to, tone } = sender(agent, item);
      return (
        <Message
          author={author}
          to={to}
          initial={author.charAt(0).toUpperCase()}
          tone={tone}
          // 左右は Go が決める(会話の持ち主へ送った側の発言が右)
          side={item.outgoing ? "right" : "left"}
          time={clock(item.at)}
          // ws_msg で送れなかった理由(Go が決める。送れたか、結果がまだなら空)
          failure={item.failure || undefined}
        >
          {/* あなたの発言は書いたまま。エージェントとオーケストレーターの文は Markdown で書かれるので描く */}
          {item.role === "user" && item.from === "" ? item.text : <Markdown source={item.text} />}
        </Message>
      );
    }
    case "work":
      return (
        <Inset>
          <WorkGroup tools={item.tools} />
        </Inset>
      );
    case "permission":
      return (
        <Inset>
          <PermissionCard agentId={agent.id} item={item} />
        </Inset>
      );
    case "question":
      return (
        <Inset>
          <QuestionCard agentId={agent.id} item={item} />
        </Inset>
      );
    case "error":
      return (
        <Inset>
          <Banner tone="danger">{item.text}</Banner>
        </Inset>
      );
    default:
      return null;
  }
}
