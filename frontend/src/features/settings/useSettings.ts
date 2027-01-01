import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AISettingsView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";
import type { Locations } from "./LocationsFields";

export function useSettings() {
  const { api } = useApp();
  return useQuery({ queryKey: queryKeys.settings, queryFn: () => api.settings() });
}

// 置き場所を保存する。置き場所が変わると、リポジトリの一覧と、取り込んだワークスペースが変わるので、取り直すまで待つ。
// 取り込みに失敗しても保存は済んでいる。そのときも取り直すかを refreshOnError で決める
export function useSaveLocations({ refreshOnError }: { refreshOnError: boolean }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ repoRoots, workspaceRoot }: Locations) =>
      api.saveLocations({ repoRoots, workspaceRoot: workspaceRoot.trim() }),
    onSettled: async (_, error) => {
      if (error && !refreshOnError) return;
      await Promise.all(
        [queryKeys.settings, queryKeys.tree, queryKeys.repos].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
}

// AI の設定を保存する。オフにした AI は使用率に出なくなり、会話も止まるので、そこも取り直す。
// オンにした AI はモデルの一覧が変わるので、それも取り直す。
// 会話を止めるのに失敗しても保存は済んでいるので、失敗しても取り直す
export function useSaveAISettings() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AISettingsView) => api.saveAISettings(input),
    onSettled: () =>
      Promise.all(
        [queryKeys.settings, queryKeys.tree, queryKeys.planUsage, queryKeys.allModels].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}

// クローズ済みのエージェントを残す数を保存する。はみ出したものは裏で消え、消えるたびにイベントでツリーを取り直す
export function useSaveKeepClosed() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (count: number) => api.saveKeepClosed(count),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.settings }),
  });
}

// 失敗しても切り替わっていることがある(オフは止めてから保存する)ので、そのときも取り直す
export function useSetRemote() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => api.setRemote(on),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.settings }),
  });
}
