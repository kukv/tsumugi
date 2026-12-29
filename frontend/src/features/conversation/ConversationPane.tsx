import { memo, type ReactNode, type RefObject, useRef, useState } from "react";
import { type AgentView, errorMessage, isDisconnected, type ItemView, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/cx";
import { ErrorState } from "../../ui/ErrorState";
import { Spinner } from "../../ui/Spinner";
import { useTaskActions } from "../task/useTaskActions";
import { agentLabel } from "../workspace/agentStatus";
import { Composer } from "./Composer";
import type { Drafts } from "./drafts";
import { column, type FocusRequest, Scroller } from "./Scroller";
import { TimelineItem } from "./TimelineItem";
import { useTimeline } from "./useTimeline";

type Props = {
  agent: AgentView;
  // エージェントのタスク
  task: TaskView;
  // 書きかけの文と添付。会話を移っても残るよう、外側が持つ
  drafts: Drafts;
  composerRef: RefObject<HTMLTextAreaElement | null>;
} & FocusRequest;

// 選んだエージェントとの会話。上に時系列、下に入力欄。クローズ済みなら、入力欄の代わりに再開のボタンを出す
export function ConversationPane({ agent, task, drafts, composerRef, ...focus }: Props) {
  return (
    <section aria-label="会話" className="flex min-h-0 flex-1 flex-col">
      <Timeline agent={agent} agents={task.agents} {...focus} />
      <div className={cx(column, "shrink-0 pb-5")}>
        {agent.closed ? (
          <ClosedBar agent={agent} />
        ) : (
          <Composer agent={agent} task={task} drafts={drafts} inputRef={composerRef} />
        )}
      </div>
    </section>
  );
}

// クローズ済みのエージェントには送れないので、入力欄の代わりに出す
function ClosedBar({ agent }: { agent: AgentView }) {
  const { online } = useApp();
  const { reopenAgent } = useTaskActions();
  return (
    <div className="flex items-center gap-3 rounded-[18px] border border-edge bg-surface-2 py-2 pr-2 pl-4 text-ink-sub">
      <p className="m-0 min-w-0 flex-1">クローズ済みのエージェントです</p>
      <Button
        variant="secondary"
        loading={reopenAgent.isPending}
        disabled={!online}
        onClick={() => reopenAgent.mutate(agent.id)}
      >
        エージェントを再開
      </Button>
    </div>
  );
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
  // 切れただけなら、取れているところまでを読めるように残す
  const lost = timeline.data !== undefined && isDisconnected(timeline.error);
  if (timeline.isError && !editorOpen && !lost) {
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

// 時系列の代わりに、真ん中に出すもの(読み込み中、失敗、やり取りが無い)
function Centered({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-ink-sub">{children}</div>;
}
