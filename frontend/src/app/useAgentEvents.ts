import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { releasePullRequestRequest } from "../features/conversation/useOutcome";
import type { AgentEvent, OpenTarget } from "./agentEvents";
import { useApp } from "./AppProviders";
import { queryKeys } from "./queryKeys";

// 作業中は行ごとにイベントが来るので、同じキーの無効化はこの間にまとめる
const coalesceMs = 150;

// イベントごとに無効にするクエリのキー。バックエンドの変更で古くなるクエリを足したらここにも足す
function keysFor(e: Exclude<AgentEvent, { type: "open" | "remoteTasks" | "remoteTimeline" }>): string[][] {
  switch (e.type) {
    case "event": {
      const keys = [queryKeys.timeline(e.agentId), queryKeys.currentWorks];
      // 差分と PR はターンの中で変わるので、行ごとではなくターンの終わりに取り直す
      return e.kind === "turn_end"
        ? [...keys, queryKeys.changesOf(e.agentId), queryKeys.pullRequestsOf(e.agentId)]
        : keys;
    }
    case "status":
      // プランの使用率はターンで増えるので、どれかのエージェントのターンが終わったら取り直す。
      // コンテキストの使用率はそのエージェントのターンで増える
      // 実際のモデルは、起動したときと、選び直して次の文を渡したときに変わる
      return [
        queryKeys.tree,
        queryKeys.currentWorks,
        queryKeys.appliedModelsOf(e.agentId),
        // プロセスが止まると、動かしていたものも無くなる(activities のイベントは来ない)
        queryKeys.activities(e.agentId),
        ...(e.status === "idle" ? [queryKeys.planUsage, queryKeys.contextUsage(e.agentId)] : []),
      ];
    case "activities":
      return [queryKeys.activities(e.agentId), queryKeys.currentWorks];
    case "task":
      return [queryKeys.tree];
    case "remote":
      return [queryKeys.remote];
  }
}

// クエリの取得が進んでいなければ解ける
function fetched(queryClient: QueryClient, queryKey: string[]): Promise<void> {
  return new Promise((resolve) => {
    if (!queryClient.isFetching({ queryKey })) return resolve();
    const off = queryClient.getQueryCache().subscribe(() => {
      if (queryClient.isFetching({ queryKey })) return;
      off();
      resolve();
    });
  });
}

// bun からのイベントを受けて、該当するクエリを無効にする(取り直す)。open は onOpen に渡す。シェルで 1 回だけ使う
export function useAgentEvents(onOpen: (target: OpenTarget) => void): void {
  const { events } = useApp();
  const queryClient = useQueryClient();
  // onOpen が描き直しで新しくなっても購読し直さない(まとめている途中の無効化が捨てられる)
  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    onOpenRef.current = onOpen;
  });

  useEffect(() => {
    // キーごとに、最初のイベントから coalesceMs 後に 1 回だけ無効にする
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    // 相手の一覧と会話は遅い回線で届くので、進行中の取得は捨てない。変わる前の中身かもしれないので、終わってから取り直す。
    // 待っている間の知らせは、その 1 回にまとめる
    const waiting = new Set<string>();
    const refetchInTurn = async (queryKey: string[]) => {
      const id = JSON.stringify(queryKey);
      if (waiting.has(id)) return;
      waiting.add(id);
      await fetched(queryClient, queryKey);
      waiting.delete(id);
      await queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
    };
    const off = events((e) => {
      if (e.type === "remoteTasks") {
        void refetchInTurn(queryKeys.remoteTasks(e.peerId));
        return;
      }
      if (e.type === "remoteTimeline") {
        void refetchInTurn(queryKeys.remoteTimelinesOf(e.peerId, e.agentId));
        return;
      }
      if (e.type === "open") {
        onOpenRef.current({ taskId: e.taskId, agentId: e.agentId, requestId: e.requestId });
        return;
      }
      // idle か stopped で、PR の依頼済みを外す。行が出ていないあいだも見落とせないので、ここで受ける
      if (e.type === "status" && (e.status === "idle" || e.status === "stopped")) {
        releasePullRequestRequest(queryClient, e.agentId);
      }
      for (const queryKey of keysFor(e)) {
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
    });
    return () => {
      off();
      timers.forEach((timer) => clearTimeout(timer));
    };
  }, [events, queryClient]);
}

// リモート接続の変化だけを受けて取り直す。許可を待つ相手は、シェルを出していないとき(初回の設定画面)にも出すので、
// useAgentEvents とは別に使う
export function useRemoteEvents(): void {
  const { events } = useApp();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      events((e) => {
        if (e.type === "remote") void queryClient.invalidateQueries({ queryKey: queryKeys.remote });
      }),
    [events, queryClient],
  );
}
