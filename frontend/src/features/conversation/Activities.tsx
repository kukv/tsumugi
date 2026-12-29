import { useQuery } from "@tanstack/react-query";
import type { ActivityView, AgentView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

function ActivityRow({ activity }: { activity: ActivityView }) {
  const { kind, description, detail, background } = activity;
  // サブエージェントは種類を、プロセスは裏で動いているかを出す。コマンドは長いので、触れたときの説明にだけ出す
  const note = kind === "subagent" ? detail : background ? "バックグラウンド" : "";
  return (
    <li
      title={detail === "" || detail === description ? description : `${description}\n${detail}`}
      className="flex items-center gap-2 px-1.5 py-1 text-xs"
    >
      <span className="min-w-0 flex-1 truncate">{description}</span>
      {note !== "" && <span className="max-w-1/2 shrink-0 truncate text-2xs text-ink-sub">{note}</span>}
    </li>
  );
}

const sections: { kind: ActivityView["kind"]; title: string }[] = [
  { kind: "subagent", title: "サブエージェント" },
  { kind: "job", title: "プロセス" },
];

// 開いている会話が、いま動かしているサブエージェントとプロセス。無い種類は見出しも出さない
export function Activities({ agent }: { agent: AgentView }) {
  const { api } = useApp();
  const { data = [] } = useQuery({
    queryKey: queryKeys.activities(agent.id),
    queryFn: () => api.activities(agent.id),
  });
  return sections.map(({ kind, title }) => {
    const rows = data.filter((a) => a.kind === kind);
    if (rows.length === 0) return null;
    return (
      <section key={kind} className="flex shrink-0 flex-col gap-1 pt-2">
        <h2 className="m-0 px-1.5 text-ui font-semibold text-ink">{title}</h2>
        <ul aria-label={title} className="m-0 flex list-none flex-col p-0">
          {rows.map((activity) => (
            <ActivityRow key={activity.id} activity={activity} />
          ))}
        </ul>
      </section>
    );
  });
}
