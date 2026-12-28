import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { ApiError, type MachineView } from "../api/client";
import { releasePullRequestRequest } from "../features/conversation/useOutcome";
import type { AgentEvent, OpenTarget } from "./agentEvents";
import { useApp } from "./AppProviders";
import { isLocal, isOnline } from "./machines";
import { machineKey, type QueryKeys, queryKeysFor, remoteKeys } from "./queryKeys";

// 作業中は行ごとにイベントが来るので、同じキーの無効化はこの間にまとめる
const coalesceMs = 150;

// イベントごとに無効にするクエリのキー。バックエンドの変更で古くなるクエリを足したらここにも足す
function keysFor(queryKeys: QueryKeys, e: Exclude<AgentEvent, { type: "open" }>): string[][] {
  switch (e.type) {
    case "event":
      // 差分と PR はターンの中で変わるので、行ごとではなくターンの終わりに取り直す
      return e.kind === "turn_end"
        ? [queryKeys.timeline(e.agentId), queryKeys.changesOf(e.agentId), queryKeys.pullRequestsOf(e.agentId)]
        : [queryKeys.timeline(e.agentId)];
    case "status":
      // プランの使用率はターンで増えるので、どれかのエージェントのターンが終わったら取り直す。
      // コンテキストの使用率はそのエージェントのターンで増える
      // 実際のモデルは、起動したときと、選び直して次の文を渡したときに変わる
      return [
        queryKeys.tree,
        queryKeys.appliedModelsOf(e.agentId),
        ...(e.status === "idle" ? [queryKeys.planUsage, queryKeys.contextUsage(e.agentId)] : []),
      ];
    case "task":
      return [queryKeys.tree];
  }
}

// イベントを受けるたびに、該当するクエリを無効にする関数を作る。stop で、まとめている途中のものを捨てる
function createInvalidator(queryClient: QueryClient) {
  // キーごとに、最初のイベントから coalesceMs 後に 1 回だけ無効にする
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const invalidate = (keys: QueryKeys, e: Exclude<AgentEvent, { type: "open" }>) => {
    // idle か stopped で、PR の依頼済みを外す。行が出ていないあいだも見落とせないので、ここで受ける
    if (e.type === "status" && (e.status === "idle" || e.status === "stopped")) {
      releasePullRequestRequest(queryClient, keys, e.agentId);
    }
    for (const queryKey of keysFor(keys, e)) {
      const id = JSON.stringify(queryKey);
      if (timers.has(id)) continue;
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          void queryClient.invalidateQueries({ queryKey });
        }, coalesceMs),
      );
    }
  };
  return { invalidate, stop: () => timers.forEach((timer) => clearTimeout(timer)) };
}

// bun からのイベントを受けて、該当するクエリを無効にする(取り直す)。open は onOpen に渡す。シェルで 1 回だけ使う
export function useAgentEvents(onOpen: (target: OpenTarget) => void): void {
  const { events, keys } = useApp();
  const queryClient = useQueryClient();
  // onOpen が描き直しで新しくなっても購読し直さない(まとめている途中の無効化が捨てられる)
  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    onOpenRef.current = onOpen;
  });

  useEffect(() => {
    const { invalidate, stop } = createInvalidator(queryClient);
    const off = events((e) => {
      if (e.type === "open") onOpenRef.current({ taskId: e.taskId, agentId: e.agentId, requestId: e.requestId });
      else invalidate(keys, e);
    });
    return () => {
      off();
      stop();
    };
  }, [events, keys, queryClient]);
}

// 手元以外の PC の変化を受けて、その PC のクエリを取り直す。シェルで 1 回だけ使う
export function useRemoteEvents(handlers: {
  // つながるたびに、PC の ID を渡して呼ぶ
  onConnected: (machine: string) => void;
  // その PC の通知が押された
  onOpen: (machine: string, target: OpenTarget) => void;
}): void {
  const { remote, apiOf } = useApp();
  const queryClient = useQueryClient();
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    if (!remote) return;
    const { invalidate, stop } = createInvalidator(queryClient);
    // 変化の知らせを受けて、まだつながったのを見ていない PC
    const changed = new Set<string>();

    // 切れていたあいだのイベントは届かないので、その PC の分を全部取り直す
    const refetchAll = async (machine: string) => {
      const keys = queryKeysFor(machine);
      void queryClient.invalidateQueries({ queryKey: machineKey(machine) });
      try {
        const tree = await queryClient.fetchQuery({ queryKey: keys.tree, queryFn: () => apiOf(machine).tree() });
        // 「依頼済み」はターンの終わりのイベントで外しているので、取り直した状態から外す
        for (const { id, status } of tree.flatMap((w) => w.tasks).flatMap((t) => t.agents)) {
          if (status === "idle" || status === "stopped") releasePullRequestRequest(queryClient, keys, id);
        }
      } catch {
        // また切れた。次につながったときに取り直す
      }
    };

    const off = remote.events((e) => {
      if (e.type === "event") {
        invalidate(queryKeysFor(e.machine), e.event);
        return;
      }
      if (e.type === "open") {
        handlersRef.current.onOpen(e.machine, e.target);
        return;
      }
      changed.add(e.machine);
      // 短い切断は状態の違いに現れないので、知らせが来るたびに、つながっていれば取り直す
      void queryClient.invalidateQueries({ queryKey: remoteKeys.machines }).then(() => {
        const machines = queryClient.getQueryData<MachineView[]>(remoteKeys.machines) ?? [];
        for (const machine of machines) {
          if (isLocal(machine) || !isOnline(machine) || !changed.delete(machine.id)) continue;
          handlersRef.current.onConnected(machine.id);
          void refetchAll(machine.id);
        }
      });
    });

    // 届いたか分からない操作は、送り直さず、取り直した画面を利用者に見てもらう
    const offMutations = queryClient.getMutationCache().subscribe((e) => {
      if (e.type !== "updated" || e.action.type !== "error") return;
      const { error } = e.action;
      if (error instanceof ApiError && error.code === "unknown_outcome" && error.machine !== "") {
        void queryClient.invalidateQueries({ queryKey: machineKey(error.machine) });
      }
    });
    return () => {
      off();
      offMutations();
      stop();
    };
  }, [remote, apiOf, queryClient]);
}
