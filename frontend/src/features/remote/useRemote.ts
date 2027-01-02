import { useIsMutating, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useApp } from "../../app/AppProviders";
import { showErrorNotice } from "../../app/notice";
import { queryKeys } from "../../app/queryKeys";
import { useSettings } from "../settings/useSettings";

// いま有効な接続コード、この PC のアドレス、覚えた相手、許可を待つ相手。変化は remote のイベントで取り直す
export function useRemoteStatus({ enabled = true } = {}) {
  const { api } = useApp();
  return useQuery({
    queryKey: queryKeys.remote,
    queryFn: () => api.remoteStatus(),
    enabled,
    // スリープすると期限切れの知らせが遅れ、切れたコードや要求が残りうるので、どちらかがある間は読み直す
    refetchInterval: (query) => (query.state.data?.code || query.state.data?.request ? 30_000 : false),
  });
}

// この PC の許可を待つ相手。設定がオンのときだけ問い合わせる(読み込み中と読めないときは、オフと同じに扱う)
export function useRemoteRequest() {
  const remote = useSettings().data?.remote ?? false;
  const status = useRemoteStatus({ enabled: remote });
  return remote ? (status.data?.request ?? null) : null;
}

// 許可するか断る。要求がもう無くて失敗することもあるので、どちらでも取り直す
export function useAnswerRemote() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) =>
      approve ? api.approveRemote(id) : api.rejectRemote(id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.remote }),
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

// 覚えた相手を取り消す。失敗しても切れていることがあるので、どちらでも取り直す。
// revoking は、確かめを閉じて開き直したあとも、返事を待っているか(二重に送らない)
export function useRevokeRemote(id: string) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const mutationKey = ["revoke-remote", id];
  const revoke = useMutation({
    mutationKey,
    mutationFn: () => api.revokeRemote(id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.remote }),
  });
  return { revoke, revoking: useIsMutating({ mutationKey }) > 0 };
}

// 相手からの送信の許可を変える。失敗しても止まっていることがあるので、どちらでも取り直す。
// changing は、許可もやめるのも含めて返事を待っているか(同じ相手に重ねて送らない)。stopping は、やめる返事を待っているか。
// 呼んだ部品が閉じたあとの失敗は通知で知らせる(許可がどうなったかを利用者が知る必要がある)
export function useSetRemoteSend(id: string) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const mutationKey = ["set-remote-send", id];
  // 呼んだ部品がまだあるか。あれば、失敗の理由はその中に出る
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const change = useMutation({
    mutationKey,
    mutationFn: (allow: boolean) => api.setRemoteSend(id, allow),
    onError: (error) => {
      if (!shown.current) showErrorNotice(error);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.remote }),
  });
  const pendings = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: (mutation) => mutation.state.variables as boolean,
  });
  return { change, changing: useIsMutating({ mutationKey }) > 0, stopping: pendings.includes(false) };
}

// 覚えた相手のアドレスを直す。changing は、ダイアログを閉じて開き直したあとも、返事を待っているか(二重に送らない)。
// sending は、返事を待っているアドレス(開き直した欄が、直す前の値に戻らないように使う)
export function useChangeRemoteAddress(id: string) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const mutationKey = ["change-remote-address", id];
  const change = useMutation({
    mutationKey,
    mutationFn: (address: string) => api.changeRemoteAddress(id, address),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.remote }),
  });
  const pendings = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: (mutation) => mutation.state.variables as string,
  });
  return { change, changing: useIsMutating({ mutationKey }) > 0, sending: pendings[pendings.length - 1] };
}

const renewKey = ["renew-remote-key"];

// この PC の鍵を作り直す。失敗しても状態が変わるので、どちらでも取り直す。
// renewing は、確かめを閉じて開き直したあとも、返事を待っているか(二重に送らない)。
// sending は、返事を待っている間に確かめに出し続ける、送った時点の中身。
// 送った確かめを閉じたあとの失敗は通知で知らせる(消えたかどうかを利用者が知る必要があるので、オフでも出す)
export function useRenewRemoteKey<T>() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  // 呼んだ確かめがまだ開いているか。開いていれば、失敗の理由はその中に出る
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const renew = useMutation({
    mutationKey: renewKey,
    mutationFn: (_shown: T) => api.renewRemoteKey(),
    onError: (error) => {
      if (!open.current) showErrorNotice(error);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.remote }),
  });
  const pendings = useMutationState({
    filters: { mutationKey: renewKey, status: "pending" },
    select: (mutation) => mutation.state.variables as T,
  });
  return { renew, renewing: useIsMutating({ mutationKey: renewKey }) > 0, sending: pendings[pendings.length - 1] };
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
