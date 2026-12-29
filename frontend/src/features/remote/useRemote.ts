import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useApp } from "../../app/AppProviders";
import { showErrorNotice } from "../../app/notice";
import { queryKeys } from "../../app/queryKeys";

// いま有効な接続コード、この PC のアドレス、つながっている相手。変化は remote のイベントで取り直す
export function useRemoteStatus() {
  const { api } = useApp();
  return useQuery({
    queryKey: queryKeys.remote,
    queryFn: () => api.remoteStatus(),
    // スリープすると期限切れの知らせが遅れ、切れたコードが残りうるので、コードがある間は読み直す
    refetchInterval: (query) => (query.state.data?.code ? 30_000 : false),
  });
}

export function useIssueRemoteCode() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.issueRemoteCode(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.remote }),
  });
}

const connectKey = ["connect-remote"];

export function useConnectRemote() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  // 呼んだダイアログがまだ開いているか。開いていれば、失敗の理由はその中に出る
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return useMutation({
    mutationKey: connectKey,
    mutationFn: ({ address, code }: { address: string; code: string }) => api.connectRemote(address, code),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.remote }),
    onError: (error) => {
      if (shown.current) return;
      // 設定をオフにして打ち切られた分は知らせない。画面が持っている値は古いことがあるので読み直す。
      // 待たせると「接続」が待ちのままになるので、待たない
      void queryClient.fetchQuery({ queryKey: queryKeys.settings, queryFn: () => api.settings(), staleTime: 0 }).then(
        (settings) => {
          if (settings.remote) showErrorNotice(error);
        },
        () => showErrorNotice(error),
      );
    },
  });
}

// 開き直したダイアログは前の接続を持っていないので、返事を待っているかはここで見る(二重に送らない)
export function useConnecting(): boolean {
  return useIsMutating({ mutationKey: connectKey }) > 0;
}
