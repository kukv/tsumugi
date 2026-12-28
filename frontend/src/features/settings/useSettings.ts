import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";
import type { Locations } from "./LocationsFields";

export function useSettings({ enabled = true } = {}) {
  const { api, keys } = useApp();
  return useQuery({ queryKey: keys.settings, queryFn: () => api.settings(), enabled });
}

// リポジトリの置き場所の候補。分からなければ ""
export function useSuggestedRepoRoot({ enabled = true } = {}): string {
  const { api, keys } = useApp();
  const root = useQuery({ queryKey: keys.suggestedRepoRoot, queryFn: () => api.suggestedRepoRoot(), enabled });
  return root.data ?? "";
}

// 置き場所を保存する。置き場所が変わると、リポジトリの一覧と、取り込んだワークスペースが変わるので、取り直すまで待つ。
// 取り込みに失敗しても保存は済んでいる。そのときも取り直すかを refreshOnError で決める
export function useSaveLocations({ refreshOnError }: { refreshOnError: boolean }) {
  const { api, keys } = useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ repoRoots, workspaceRoot }: Locations) =>
      api.saveLocations({ repoRoots, workspaceRoot: workspaceRoot.trim() }),
    onSettled: async (_, error) => {
      if (error && !refreshOnError) return;
      await Promise.all(
        [keys.settings, keys.tree, keys.repos].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
    },
  });
}
