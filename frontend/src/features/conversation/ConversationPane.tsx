import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useRef } from "react";
import { type AgentView, errorMessage, type ItemView, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { ErrorState } from "../../ui/ErrorState";
import { Message } from "../../ui/Message";
import { Spinner } from "../../ui/Spinner";
import { agentLabel, appSender, displayName, orchestratorLabel, orchestratorName } from "../workspace/agentStatus";
import { Composer } from "./Composer";
import { Markdown } from "./Markdown";
import { PermissionCard } from "./PermissionCard";
import { QuestionCard } from "./QuestionCard";
import { useTimeline } from "./useTimeline";
import { WorkGroup } from "./WorkGroup";

type HeaderProps = {
  task: TaskView;
  agent: AgentView;
  onCloseTask: () => void;
};

// 見出しの帯はつかんで窓を動かせるので、操作のボタンだけ外す
const noDrag = { "--wails-draggable": "no-drag" } as CSSProperties;

// 会話の見出し。タスク名と相手、右に操作。置き場所は会話のカードの上端の帯(高さ 46px。Shell が決める)。
// オーケストレーターのいるタスクのエージェントは、オーケストレーターとの会話になる
export function ConversationHeader({ task, agent, onCloseTask }: HeaderProps) {
  const counterpart = task.solo || agent.role === "orchestrator" ? "あなた" : orchestratorLabel;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      {/* 帯は低いので、タスク名と会話の名前を 1 行に並べる(タスク名 / 会話) */}
      <div className="flex min-w-0 items-baseline gap-1.5 text-ui">
        <span className="max-w-60 shrink truncate text-ink-sub">{task.name}</span>
        <span aria-hidden="true" className="shrink-0 text-idle">
          /
        </span>
        <h2 className="m-0 min-w-0 truncate text-ui font-bold">
          {counterpart} ⇄ {agentLabel(agent)}
        </h2>
      </div>
      <div className="flex-1" />
      <div style={noDrag} className="flex shrink-0 items-center gap-2.5">
        <AgentActions agent={agent} terminal={agent.status === "terminal"} />
        <Button size="sm" variant="ghost" onClick={onCloseTask}>
          タスクを閉じる
        </Button>
      </div>
    </div>
  );
}

// 選んだエージェントとの会話。上に時系列、下に入力欄
export function ConversationPane({ agent }: { agent: AgentView }) {
  return (
    <section aria-label="会話" className="flex min-h-0 flex-1 flex-col">
      <Timeline agent={agent} />
      <Composer agent={agent} />
    </section>
  );
}

// ターミナルで開く・止める、ターミナルで操作中ならアプリに戻す。見出しの帯に収まるよう小さいボタンにする。失敗はアプリの通知で出す
function AgentActions({ agent, terminal }: { agent: AgentView; terminal: boolean }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const options = {
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["tree"] }),
    onError: (e: unknown) => showNotice(errorMessage(e)),
  };
  const open = useMutation({ mutationFn: () => api.openInTerminal(agent.id), ...options });
  const back = useMutation({ mutationFn: () => api.returnFromTerminal(agent.id), ...options });
  const stop = useMutation({ mutationFn: () => api.interrupt(agent.id), ...options });

  if (terminal) {
    return (
      <>
        <span className="text-xs text-ink-sub">ターミナルで操作中</span>
        {/* 終了せずに戻すと、ターミナルとアプリの両方が同じセッションを動かしてしまう */}
        <span className="text-xs text-ink-sub">ターミナルの claude を終了してから戻してください。</span>
        <Button size="sm" variant="secondary" loading={back.isPending} onClick={() => back.mutate()}>
          アプリに戻す
        </Button>
      </>
    );
  }
  // 止めるものが無い(待機中・停止中)ときは押せなくする。判定の正本は Go
  const idle = agent.status === "idle" || agent.status === "stopped";
  return (
    <>
      <Button size="sm" variant="secondary" loading={open.isPending} onClick={() => open.mutate()}>
        ターミナルで開く
      </Button>
      <Button size="sm" variant="danger" loading={stop.isPending} disabled={idle} onClick={() => stop.mutate()}>
        止める
      </Button>
    </>
  );
}

// 時刻(RFC 3339)を「10:43」にする
function clock(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}

// Go が組んだ項目をそのまま上から並べる
function Timeline({ agent }: { agent: AgentView }) {
  const timeline = useTimeline(agent.id);
  const scroller = useRef<HTMLDivElement>(null);
  const count = timeline.data?.length ?? 0;

  // 項目が増えたらいちばん下を見せる
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count]);

  let body;
  if (timeline.isPending) {
    body = (
      <div className="flex flex-1 items-center justify-center text-ink-sub">
        <Spinner />
      </div>
    );
  } else if (timeline.isError) {
    body = (
      <ErrorState
        message={errorMessage(timeline.error)}
        onRetry={() => void timeline.refetch()}
        retrying={timeline.isFetching}
      />
    );
  } else if (timeline.data.length === 0) {
    body = <EmptyState title="まだやり取りはありません" description="下の入力欄から指示を送ると始まります。" />;
  } else {
    body = timeline.data.map((item, i) => (
      // 項目は ID を持たず、古い順に後ろへ足されるだけなので位置で区別する(開いた作業が取り直しで閉じない)
      <TimelineItem key={i} agent={agent} item={item} />
    ));
  }
  return (
    <div ref={scroller} className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-6 py-[18px]">
      {body}
    </div>
  );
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

function TimelineItem({ agent, item }: { agent: AgentView; item: ItemView }) {
  switch (item.kind) {
    case "message": {
      // アプリからの知らせは人の発言でないので、吹き出しにせず案内で出す
      if (item.role === "user" && item.from === appSender) {
        return (
          <div className="ml-11 max-w-[620px]">
            <Banner tone="info">
              {/* 本文はエージェントに宛てた文(ws_msg など)なので、利用者が誰宛てか分かるよう先に書く */}
              <p className="mb-1 font-semibold">アプリからエージェントへの知らせ</p>
              <Markdown source={item.text} />
            </Banner>
          </div>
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
        <div className="ml-11 max-w-[620px]">
          <WorkGroup tools={item.tools} />
        </div>
      );
    case "permission":
      return (
        <div className="ml-11 max-w-[620px]">
          <PermissionCard agentId={agent.id} item={item} />
        </div>
      );
    case "question":
      return (
        <div className="ml-11 max-w-[620px]">
          <QuestionCard agentId={agent.id} item={item} />
        </div>
      );
    case "error":
      return (
        <div className="ml-11 max-w-[620px]">
          <Banner tone="danger">{item.text}</Banner>
        </div>
      );
    default:
      return null;
  }
}
