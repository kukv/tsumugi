import { type QueryClient, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

// push やレビュー、CI はイベントでは分からないので、出しているあいだは間をおいて取り直す
const changesInterval = 60_000;
// PR は GitHub に聞くので、手元の git で済む差分より間をあける
const pullRequestInterval = 180_000;

// ブランチの差分の量。ターンが終わったときにも取り直す
export function useChanges(agentId: string, worktree: string) {
  const { api } = useApp();
  return useQuery({
    queryKey: queryKeys.changes(agentId, worktree),
    queryFn: () => api.changes(agentId, worktree),
    refetchInterval: changesInterval,
  });
}

// ブランチの PR と、レビューと CI のまとめ。ターンが終わったときにも取り直す
export function usePullRequest(agentId: string, worktree: string) {
  const { api } = useApp();
  return useQuery({
    queryKey: queryKeys.pullRequest(agentId, worktree),
    queryFn: () => api.pullRequest(agentId, worktree),
    refetchInterval: pullRequestInterval,
  });
}

// 画面に出すエラー。値が一度も取れていないクエリは、取り直しを始めるとエラーが消えて読み込み中に戻るので、
// 結果が出るまで前のエラーを残す(取り直すたびに理由が消えて、下の行が動かないように)
export function useSettledError({ isPending, error }: { isPending: boolean; error: Error | null }): Error | null {
  const [settled, setSettled] = useState(error);
  if (!isPending && error !== settled) setSettled(error);
  return settled;
}

const requestPullRequestName = "request-pull-request";

// 「PR を作る」の依頼(mutation)のキー。行は「依頼済み」をこの mutation の結果から読む
const requestPullRequestKey = (agentId: string, worktree: string) => [requestPullRequestName, agentId, worktree];

// 「PR を作る」の依頼と、最後に押した分の結果
export function useRequestPullRequest(agentId: string, worktree: string) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const mutationKey = requestPullRequestKey(agentId, worktree);
  const request = useMutation({
    mutationKey,
    mutationFn: () => api.requestPullRequest(agentId, worktree),
    // 欄を離れても結果を残す。届いた依頼は、頼んだ相手のターンが終わったら消える(useAgentEvents)
    gcTime: Infinity,
    // 取り直しは待たない。待つあいだは送っている途中の扱いになり、ターンの終わりを取りこぼす
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.changes(agentId, worktree) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.pullRequest(agentId, worktree) });
    },
  });
  // 欄を離れて戻っても、依頼済みと失敗の理由が分かるよう、最後に押した分をキャッシュから読む
  const [lastRequest] = useMutationState({
    filters: { mutationKey },
    select: ({ state }) => ({ status: state.status, error: state.error }),
  }).slice(-1);
  return { request, lastRequest };
}

// エージェントのターンが終わったら、届いた依頼を忘れて「依頼済み」を外す。リードは何行も持てるので、行ごとに見る。
// 送っている途中の依頼と、最後が失敗のもの(理由を出したまま)は残す
export function releasePullRequestRequest(queryClient: QueryClient, agentId: string): void {
  const cache = queryClient.getMutationCache();
  const requests = cache.findAll({ mutationKey: [requestPullRequestName, agentId] });
  const rowOf = (request: (typeof requests)[number]) => String(request.options.mutationKey?.[2]);
  // 後のものが上書きするので、行ごとに最後に押した分の結果が残る
  const last = new Map(requests.map((request) => [rowOf(request), request.state.status]));
  // 前の失敗が残ると、最後の分として読まれるので、その行の分をまとめて消す
  requests.filter((request) => last.get(rowOf(request)) === "success").forEach((request) => cache.remove(request));
}
