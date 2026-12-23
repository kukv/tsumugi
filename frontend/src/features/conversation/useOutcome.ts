import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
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

// 画面に出すエラー。値が一度も取れていないクエリは、取り直しを始めるとエラーが消えて読み込み中に戻るので、
// 結果が出るまで前のエラーを残す(取り直すたびに理由が消えて、下の行が動かないように)
export function useSettledError({ isPending, error }: { isPending: boolean; error: Error | null }): Error | null {
  const [settled, setSettled] = useState(error);
  if (!isPending && error !== settled) setSettled(error);
  return settled;
}
