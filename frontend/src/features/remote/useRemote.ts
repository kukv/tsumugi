import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

// いま有効な接続コード、この PC のアドレス、つながっている相手。変化は remote のイベントで取り直す
export function useRemoteStatus() {
  const { api } = useApp();
  return useQuery({ queryKey: queryKeys.remote, queryFn: () => api.remoteStatus() });
}

export function useIssueRemoteCode() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.issueRemoteCode(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.remote }),
  });
}

export function useConnectRemote() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ address, code }: { address: string; code: string }) => api.connectRemote(address, code),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.remote }),
  });
}
