import { useQuery } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";

// push やレビュー、CI はイベントでは分からないので、出しているあいだは間をおいて取り直す
const refetchInterval = 60_000;

// エージェントのブランチの差分の量。ターンが終わったときにも取り直す
export function useChanges(agentId: string) {
  const { api } = useApp();
  return useQuery({ queryKey: ["changes", agentId], queryFn: () => api.changes(agentId), refetchInterval });
}

// エージェントのブランチの PR と、レビューと CI のまとめ。ターンが終わったときにも取り直す
export function usePullRequest(agentId: string) {
  const { api } = useApp();
  return useQuery({ queryKey: ["pull-request", agentId], queryFn: () => api.pullRequest(agentId), refetchInterval });
}
