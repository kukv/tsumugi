import { useQuery } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";

// エージェントのコンテキストの使用率。そのエージェントのターンが終わったときに取り直す
export function useContextUsage(agentId: string) {
  const { api, keys } = useApp();
  return useQuery({ queryKey: keys.contextUsage(agentId), queryFn: () => api.contextUsage(agentId) });
}
