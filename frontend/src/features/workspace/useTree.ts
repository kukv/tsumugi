import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

// ワークスペース → タスク → エージェント(いまの状態つき)。agent:status で取り直す
export function useTree() {
  const { api } = useApp();
  return useQuery({ queryKey: queryKeys.tree, queryFn: () => api.tree() });
}

// ツリーを取り直す。返した Promise は、取り直し終えるまで待つときに使う
export function useRefreshTree(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: queryKeys.tree });
}
