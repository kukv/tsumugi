import { useQuery } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";

// エージェントの時系列(バックエンドが組んだ項目)。agent:event で取り直す
export function useTimeline(agentId: string) {
  const { api, keys } = useApp();
  return useQuery({ queryKey: keys.timeline(agentId), queryFn: () => api.timeline(agentId) });
}
