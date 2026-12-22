import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CSSProperties } from "react";
import { type AgentView, errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/cx";
import { StatusGlyph } from "../../ui/StatusGlyph";
import { agentLabel, statusLabel } from "../workspace/agentStatus";
import { agentNow } from "./agentNow";
import { Outcomes } from "./Outcomes";
import { head, inputText } from "./summary";
import { useTimeline } from "./useTimeline";

// 見出しの帯はつかんで窓を動かせる
const drag = { "--wails-draggable": "drag" } as CSSProperties;

// 右の欄に並べる枚。orchestrator は会話で見ているので、エージェントの会話を見ているときに返事待ちなら「指揮」として足す
function cardsOf(task: TaskView, currentAgentId: string): { agent: AgentView; title: string }[] {
  const orchestrator = task.agents.find((a) => a.role === "orchestrator");
  const members = task.agents.filter((a) => a.role !== "orchestrator").map((agent) => ({ agent, title: agentLabel(agent) }));
  // 返事待ちを先に。sort は安定なので残りはツリーの順のまま
  members.sort((a, b) => Number(b.agent.status === "waiting") - Number(a.agent.status === "waiting"));
  if (orchestrator && orchestrator.id !== currentAgentId && orchestrator.status === "waiting") {
    members.unshift({ agent: orchestrator, title: "指揮" });
  }
  return members;
}

function AgentCard({
  agent,
  title,
  current,
  onOpen,
}: {
  agent: AgentView;
  title: string;
  // この枚の会話を開いているか。開いていれば、許可と質問は会話の中にあるので重ねて出さない
  current: boolean;
  onOpen: (agent: AgentView) => void;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const timeline = useTimeline(agent.id);
  const now = agentNow(timeline.data ?? []);
  const respond = useMutation({
    mutationFn: (allow: boolean) => {
      // permission があるときだけボタンを出すので、ここでは必ずある
      if (!now.permission) throw new Error("待っている許可がありません");
      return api.respondPermission(agent.id, now.permission.requestId, allow);
    },
    // 二重に返事して断られたときも、通知で理由を出し、最新の状態に取り直す
    onError: (e: unknown) => showNotice(errorMessage(e)),
    // 取り直しが終わるまで押せないままにする(await させる)
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["timeline", agent.id] }),
        queryClient.invalidateQueries({ queryKey: ["tree"] }),
      ]),
  });
  const locked = respond.isPending;
  // 止まった後の時系列にも終わっていない作業が残るので、「を実行中」は作業中のときだけ出す
  const working = agent.status === "working" || agent.status === "starting";
  return (
    <div className={cx("shrink-0 rounded-card bg-surface-2 p-1", current && "ring-1 ring-edge")}>
      {/* 許可と拒否はボタンの中に入れられないので、会話を開くボタンの外に並べる */}
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        onClick={() => onOpen(agent)}
        className="flex w-full flex-col gap-0.5 rounded-control px-2 py-1.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-ink"
      >
        <span className="flex w-full items-center gap-2">
          <StatusGlyph status={agent.status} />
          <span className="min-w-0 flex-1 truncate text-ui font-medium">{title}</span>{" "}
          <span
            className={cx("shrink-0 text-2xs", agent.status === "waiting" ? "font-medium text-waiting" : "text-ink-sub")}
          >
            {statusLabel(agent.status)}
          </span>
        </span>{" "}
        {agent.branch && <span className="w-full truncate pl-6 text-2xs text-ink-sub">{agent.branch}</span>}{" "}
        {working && now.running && (
          <span className="w-full truncate pl-6 text-2xs text-working">{`${now.running} を実行中`}</span>
        )}
        {!current && now.question && (
          <span className="w-full pl-6 text-xs break-all text-ink-sub">{head(now.question)}</span>
        )}
      </button>
      {!current && now.permission && (
        <div className="flex flex-col gap-2 px-2 pt-1 pb-2">
          <p className="m-0 rounded-control bg-surface px-2 py-1.5 font-mono text-2xs break-all">
            {`${now.permission.toolName} ${head(inputText(now.permission.input))}`.trim()}
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            <Button variant="secondary" size="sm" aria-label={`${title} を拒否`} disabled={locked} onClick={() => respond.mutate(false)}>
              拒否
            </Button>
            <Button variant="primary" size="sm" aria-label={`${title} を許可`} disabled={locked} onClick={() => respond.mutate(true)}>
              許可
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// 会話の右の欄。エージェントごとの様子と、その場での許可・拒否。下に成果
export function AgentsPanel({
  task,
  currentAgentId,
  onOpen,
}: {
  task: TaskView;
  currentAgentId: string;
  onOpen: (agent: AgentView) => void;
}) {
  const cards = cardsOf(task, currentAgentId);
  // 人数と成果に指揮は入れない。指揮が返事待ちになって枚が足されただけで、人が増えたように見せない
  const members = task.agents.filter((a) => a.role !== "orchestrator");
  return (
    <aside aria-label="エージェント" className="flex w-[290px] shrink-0 flex-col overflow-hidden rounded-pane bg-surface shadow-pane">
      <div style={drag} className="flex h-11 shrink-0 items-center gap-2 px-4">
        <h2 className="m-0 text-ui font-semibold text-ink">エージェント</h2>
        <span className="text-xs text-ink-sub">{members.length}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 pt-0.5 pb-3">
        {cards.length === 0 && <p className="m-0 px-1.5 text-xs text-ink-sub">まだいません。指揮に頼むと増えます。</p>}
        {cards.map(({ agent, title }) => (
          <AgentCard key={agent.id} agent={agent} title={title} current={agent.id === currentAgentId} onOpen={onOpen} />
        ))}
        {members.length > 0 && <Outcomes agents={members} />}
      </div>
    </aside>
  );
}
