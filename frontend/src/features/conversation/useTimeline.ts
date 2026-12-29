import { useQuery } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

// エージェントの時系列(バックエンドが組んだ項目)。agent:event で取り直す
export function useTimeline(agentId: string) {
  const { api } = useApp();
  return useQuery({ queryKey: queryKeys.timeline(agentId), queryFn: () => api.timeline(agentId) });
}
