import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type AgentView, errorMessage, type TaskView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showNotice } from "../../app/notice";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { StatusDot } from "../../ui/StatusDot";
import { agentLabel, statusLabel } from "../workspace/agentStatus";
import { agentNow } from "./agentNow";
import { head, inputText } from "./summary";
import { useTimeline } from "./useTimeline";

// 「いま」の欄に並べる枚。orchestrator は会話のカードで見ているので、エージェントの会話を見ているときに返事待ちなら「指揮」として足す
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

function AgentCard({ agent, title, onOpen }: { agent: AgentView; title: string; onOpen: (agent: AgentView) => void }) {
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
  // 止まった後の時系列にも終わっていない作業が残るので、「を実行中…」は作業中のときだけ出す
  const working = agent.status === "working" || agent.status === "starting";
  const open = (
    <Button variant="ghost" size="sm" aria-label={`${title} の会話へ`} onClick={() => onOpen(agent)}>
      会話へ
    </Button>
  );
  return (
    <Card tone={agent.status === "waiting" ? "warning" : "default"}>
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={() => onOpen(agent)}
          className="flex items-center gap-2 rounded-control text-left text-ui text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <StatusDot status={agent.status} />
          <span className="min-w-0 flex-1 truncate font-semibold">{title}</span>
          {" "}
          <span className="shrink-0 text-xs text-ink-sub">{statusLabel(agent.status)}</span>
        </button>
        {working && now.running && <p className="m-0 truncate text-xs text-ink-sub">{`${now.running} を実行中…`}</p>}
        {now.permission && (
          <>
            <p className="m-0 font-mono text-xs break-all">
              {`${now.permission.toolName} ${head(inputText(now.permission.input))}`.trim()}
            </p>
            <div className="flex gap-2">
              <Button variant="primary" size="sm" aria-label={`${title} を許可`} disabled={locked} onClick={() => respond.mutate(true)}>
                許可
              </Button>
              <Button variant="secondary" size="sm" aria-label={`${title} を拒否`} disabled={locked} onClick={() => respond.mutate(false)}>
                拒否
              </Button>
              {open}
            </div>
          </>
        )}
        {now.question && (
          <>
            <p className="m-0 text-xs break-all">{head(now.question)}</p>
            <div className="flex">{open}</div>
          </>
        )}
      </div>
    </Card>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="m-0 text-xs font-semibold text-ink-sub">{title}</h2>
      {children}
    </section>
  );
}

// 会話の右の「いま」の欄。エージェントごとの様子と、その場での許可・拒否。成果と PR は後で中身を入れる
export function NowPanel({
  task,
  currentAgentId,
  onOpen,
}: {
  task: TaskView;
  currentAgentId: string;
  onOpen: (agent: AgentView) => void;
}) {
  const cards = cardsOf(task, currentAgentId);
  return (
    <aside aria-label="いま" className="flex w-[290px] shrink-0 flex-col overflow-hidden rounded-pane bg-surface">
      <div className="flex h-[46px] shrink-0 items-center border-b border-line px-4">
        <h2 className="m-0 text-ui font-semibold text-ink">いま</h2>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
        <Section title="エージェント">
          {cards.map(({ agent, title }) => (
            <AgentCard key={agent.id} agent={agent} title={title} onOpen={onOpen} />
          ))}
        </Section>
        <Section title="成果">
          <p className="m-0 text-xs text-ink-sub">まだありません</p>
        </Section>
        <Section title="PR">
          <p className="m-0 text-xs text-ink-sub">まだありません</p>
        </Section>
      </div>
    </aside>
  );
}
