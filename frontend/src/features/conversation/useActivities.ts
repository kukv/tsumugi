import { useQueries } from "@tanstack/react-query";
import type { ActivityView, AgentView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

export type AgentActivities = { agent: AgentView; activities: ActivityView[] };

// いま動かしているサブエージェントとプロセスを、人ごとにまとめる。並びは agents の順。
// 何も動かしていない人と、読めていない人は出さない
export function useActivities(agents: AgentView[]): AgentActivities[] {
  const { api } = useApp();
  const results = useQueries({
    queries: agents.map((a) => ({ queryKey: queryKeys.activities(a.id), queryFn: () => api.activities(a.id) })),
  });
  return agents
    .map((agent, i) => ({ agent, activities: results[i]?.data ?? [] }))
    .filter(({ activities }) => activities.length > 0);
}
