import { useQuery } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";

// エージェントのコンテキストの使用率。そのエージェントのターンが終わったときに取り直す
export function useContextUsage(agentId: string) {
  const { api } = useApp();
  return useQuery({ queryKey: ["context-usage", agentId], queryFn: () => api.contextUsage(agentId) });
}
