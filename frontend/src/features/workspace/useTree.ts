import { useQuery } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";

// ワークスペース → タスク → エージェント(いまの状態つき)。agent:status で取り直す
export function useTree() {
  const { api } = useApp();
  return useQuery({ queryKey: ["tree"], queryFn: () => api.tree() });
}
