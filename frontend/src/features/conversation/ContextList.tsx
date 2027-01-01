import type { AgentView } from "../../api/client";
import { Meter } from "../../ui/Meter";
import { aiNames } from "../model/labels";
import { agentLabel } from "../workspace/agentStatus";
import { useContextUsage } from "./useContextUsage";

const tokens = new Intl.NumberFormat("ja-JP");

function ContextRow({ agent, onOpen }: { agent: AgentView; onOpen: (agent: AgentView) => void }) {
  const { data } = useContextUsage(agent.id);
  const name = agentLabel(agent);
  // 一度も取れていなければ名前だけを出す(0% と見せない)
  const usage = data?.known ? data : undefined;
  const count = usage && `${tokens.format(usage.tokens)} / ${tokens.format(usage.maxTokens)}`;
  return (
    <li>
      <button
        type="button"
        // 切れた名前を確かめられるよう、名前も出す。取れていなければ名前だけ
        title={count ? `${name}\n${count}（自動圧縮の枠）` : name}
        onClick={() => onOpen(agent)}
        className="group flex w-full flex-col rounded-control px-1.5 py-1 text-left text-xs hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-ink"
      >
        <span className="flex w-full items-center gap-2">
          <span className="w-28 min-w-0 shrink-0 truncate">{name}</span>
          {usage && (
            <>
              <Meter percent={usage.percent} high={usage.high} label={`${name} のコンテキスト`} />
              <span className="shrink-0 text-right whitespace-nowrap text-ink-sub tabular-nums group-hover:text-ink">{`${Math.round(usage.percent)}%`}</span>
            </>
          )}
        </span>
        {count && (
          <span className="flex w-full justify-between gap-2 text-2xs text-ink-sub tabular-nums group-hover:text-ink">
            <span>{aiNames[agent.choice.ai]}</span>
            <span>{count}</span>
          </span>
        )}
      </button>
    </li>
  );
}

// リードとエージェント全員のコンテキストの使用率。並びはツリーの順のまま
export function ContextList({ agents, onOpen }: { agents: AgentView[]; onOpen: (agent: AgentView) => void }) {
  return (
    <ul aria-label="コンテキスト" className="m-0 flex list-none flex-col p-0">
      {agents.map((agent) => (
        <ContextRow key={agent.id} agent={agent} onOpen={onOpen} />
      ))}
    </ul>
  );
}
