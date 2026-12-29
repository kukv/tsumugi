import type { ActivityView, AgentView } from "../../api/client";
import { agentLabel } from "../workspace/agentStatus";
import { type RunningActivity, useActivities } from "./useActivities";

function ActivityRow({ agent, activity, onOpen }: RunningActivity & { onOpen: (agent: AgentView) => void }) {
  const { kind, description, detail, background } = activity;
  // コマンドは長いので、触れたときの説明にだけ出す
  const notes = [kind === "subagent" ? detail : "", background ? "バックグラウンド" : ""].filter((s) => s !== "");
  return (
    <li>
      <button
        type="button"
        title={detail === "" || detail === description ? description : `${description}\n${detail}`}
        onClick={() => onOpen(agent)}
        className="group flex w-full flex-col rounded-control px-1.5 py-1 text-left text-xs hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-ink"
      >
        <span className="w-full truncate">{description}</span>
        <span className="flex w-full justify-between gap-2 text-2xs text-ink-sub group-hover:text-ink">
          <span className="min-w-0 truncate">{agentLabel(agent)}</span>
          <span className="max-w-2/3 shrink-0 truncate">{notes.join(" ・ ")}</span>
        </span>
      </button>
    </li>
  );
}

const sections: { kind: ActivityView["kind"]; title: string }[] = [
  { kind: "subagent", title: "サブエージェント" },
  { kind: "job", title: "プロセス" },
];

// リードとエージェント全員が、いま動かしているサブエージェントとプロセス。無い種類は見出しも出さない
export function Activities({ agents, onOpen }: { agents: AgentView[]; onOpen: (agent: AgentView) => void }) {
  const running = useActivities(agents);
  return sections.map(({ kind, title }) => {
    const rows = running.filter((r) => r.activity.kind === kind);
    if (rows.length === 0) return null;
    return (
      <section key={kind} className="flex shrink-0 flex-col gap-1 pt-2">
        <h2 className="m-0 px-1.5 text-ui font-semibold text-ink">{title}</h2>
        <ul aria-label={title} className="m-0 flex list-none flex-col p-0">
          {rows.map(({ agent, activity }) => (
            <ActivityRow key={`${agent.id}/${activity.id}`} agent={agent} activity={activity} onOpen={onOpen} />
          ))}
        </ul>
      </section>
    );
  });
}
