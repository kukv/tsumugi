import { useQueries } from "@tanstack/react-query";
import type { ActivityView, AgentView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

export type RunningActivity = { agent: AgentView; activity: ActivityView };

// 全員がいま動かしているサブエージェントとプロセス。並びは agents の順。読めていない人の分は出さない
export function useActivities(agents: AgentView[]): RunningActivity[] {
  const { api } = useApp();
  const results = useQueries({
    queries: agents.map((a) => ({ queryKey: queryKeys.activities(a.id), queryFn: () => api.activities(a.id) })),
  });
  return agents.flatMap((agent, i) => (results[i]?.data ?? []).map((activity) => ({ agent, activity })));
}
