import { Bot, SquareTerminal } from "lucide-react";
import type { ActivityView, AgentView } from "../../api/client";
import { agentLabel } from "../workspace/agentStatus";
import { useActivities } from "./useActivities";

const kinds = {
  subagent: { label: "サブエージェント", icon: Bot },
  job: { label: "プロセス", icon: SquareTerminal },
};

function ActivityRow({ activity, onOpen }: { activity: ActivityView; onOpen: () => void }) {
  const { kind, description, detail, background } = activity;
  const { label, icon: Icon } = kinds[kind];
  // サブエージェントは種類を、プロセスは裏で動いているかを出す。コマンドは長いので、触れたときの説明にだけ出す
  const note = kind === "subagent" ? detail : background ? "バックグラウンド" : "";
  return (
    <li>
      <button
        type="button"
        title={[label, description, detail === description ? "" : detail].filter((s) => s !== "").join("\n")}
        onClick={onOpen}
        className="group flex w-full items-center gap-2 rounded-control px-1.5 py-1 text-left text-xs hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-ink"
      >
        <Icon size={14} role="img" aria-label={label} className="shrink-0 text-ink-sub group-hover:text-ink" />{" "}
        <span className="min-w-0 flex-1 truncate">{description}</span>{" "}
        {note !== "" && (
          <span className="max-w-1/2 shrink-0 truncate text-2xs text-ink-sub group-hover:text-ink">{note}</span>
        )}
      </button>
    </li>
  );
}

// リードとエージェントが、いま動かしているサブエージェントとプロセス。人ごとに分け、誰も動かしていなければ見出しも出さない
export function Activities({ agents, onOpen }: { agents: AgentView[]; onOpen: (agent: AgentView) => void }) {
  const running = useActivities(agents);
  if (running.length === 0) return null;
  return (
    <section className="flex shrink-0 flex-col gap-2 pt-2">
      <h2 className="m-0 px-1.5 text-ui font-semibold text-ink">実行中</h2>
      {running.map(({ agent, activities }) => {
        const name = agentLabel(agent);
        return (
          <div key={agent.id}>
            <h3 title={name} className="m-0 truncate px-1.5 text-2xs font-medium text-ink-sub">
              {name}
            </h3>
            <ul aria-label={`${name} の実行中`} className="m-0 flex list-none flex-col p-0">
              {activities.map((activity) => (
                <ActivityRow key={activity.id} activity={activity} onOpen={() => onOpen(agent)} />
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
