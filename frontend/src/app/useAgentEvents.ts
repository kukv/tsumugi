import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { releasePullRequestRequest } from "../features/conversation/useOutcome";
import type { AgentEvent, OpenTarget } from "./agentEvents";
import { useApp } from "./AppProviders";
import { queryKeys } from "./queryKeys";

// 作業中は行ごとにイベントが来るので、同じキーの無効化はこの間にまとめる
const coalesceMs = 150;

// イベントごとに無効にするクエリのキー。バックエンドの変更で古くなるクエリを足したらここにも足す
function keysFor(e: Exclude<AgentEvent, { type: "open" }>): string[][] {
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
        // プロセスが止まると、動かしていたものも無くなる(activities のイベントは来ない)
        queryKeys.activities(e.agentId),
        ...(e.status === "idle" ? [queryKeys.planUsage, queryKeys.contextUsage(e.agentId)] : []),
      ];
    case "activities":
      return [queryKeys.activities(e.agentId)];
    case "task":
      return [queryKeys.tree];
    case "remote":
      return [queryKeys.remote];
  }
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
    const off = events((e) => {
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
