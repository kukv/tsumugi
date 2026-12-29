import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RemoteApi } from "../../api/remote";
import { remoteKeys } from "../../app/queryKeys";

// コードを出しているあいだの、取り直す間隔。相手がコードを使い終えたことは知らされないので、許可した PC が増えるのを見る
const pairingRefetchMs = 3000;

export function useRemoteSettings(api: RemoteApi, pairing: boolean) {
  return useQuery({
    queryKey: remoteKeys.settings,
    queryFn: () => api.remoteSettings(),
    refetchInterval: pairing ? pairingRefetchMs : false,
  });
}

// 変えたら、設定と PC の一覧を取り直すまで待つ
export function useRemoteActions(api: RemoteApi) {
  const queryClient = useQueryClient();
  const onSuccess = () =>
    Promise.all(
      [remoteKeys.settings, remoteKeys.machines].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
  return {
    // オンにできなくても、途中までの公開が残ることがあるので、失敗しても取り直す
    setAccess: useMutation({ mutationFn: (on: boolean) => api.setRemoteAccess(on), onSettled: onSuccess }),
    startPairing: useMutation({ mutationFn: () => api.startPairing() }),
    pair: useMutation({
      mutationFn: ({ host, code }: { host: string; code: string }) => api.pairMachine(host, code),
      onSuccess,
    }),
    remove: useMutation({ mutationFn: (id: string) => api.removeMachine(id), onSuccess }),
    revoke: useMutation({ mutationFn: (id: string) => api.revokePeer(id), onSuccess }),
    setDistro: useMutation({
      mutationFn: ({ name, on }: { name: string; on: boolean }) => api.setDistro(name, on),
      onSuccess,
    }),
  };
}
