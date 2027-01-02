import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { Api, RemoteView } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

type Peer = Pick<RemoteView["peers"][number], "id" | "canListTasks">;

// つながっている相手のタスクの一覧。変化は useAgentEvents が取り直す
export const remoteTasksQuery = (api: Api, { id, canListTasks }: Peer) =>
  queryOptions({
    queryKey: queryKeys.remoteTasks(id),
    queryFn: () => api.remoteTasks(id),
    enabled: canListTasks,
  });

export function useRemoteTasks(peer: Peer) {
  const { api } = useApp();
  return useQuery(remoteTasksQuery(api, peer));
}

// いなくなった相手と、切れた相手の一覧を捨てる。残すと、つなぎ直したときに前の接続の一覧が出る
export function useDropGoneRemoteTasks(peers: RemoteView["peers"] | undefined) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!peers) return;
    queryClient.removeQueries({
      queryKey: queryKeys.allRemoteTasks,
      predicate: (query) => !peers.some((p) => p.connected && p.id === query.queryKey[1]),
    });
  }, [peers, queryClient]);
}
