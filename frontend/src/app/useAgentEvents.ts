import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { AgentEvent } from "./agentEvents";
import { useApp } from "./AppProviders";

// 作業中は行ごとにイベントが来るので、同じキーの無効化はこの間にまとめる
const coalesceMs = 150;

// イベントごとに無効にするクエリのキー。Go 側の変更で古くなるクエリを足したらここにも足す
function keyFor(e: AgentEvent): string[] {
  switch (e.type) {
    case "event":
      return ["timeline", e.agentId];
    case "status":
    case "task":
      return ["tree"];
  }
}

// Wails のイベントを受けて、該当するクエリを無効にする(取り直す)。シェルで 1 回だけ使う
export function useAgentEvents(): void {
  const { events } = useApp();
  const queryClient = useQueryClient();

  useEffect(() => {
    // キーごとに、最初のイベントから coalesceMs 後に 1 回だけ無効にする
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const off = events((e) => {
      const queryKey = keyFor(e);
      const id = JSON.stringify(queryKey);
      if (timers.has(id)) return;
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          void queryClient.invalidateQueries({ queryKey });
        }, coalesceMs),
      );
    });
    return () => {
      off();
      timers.forEach((timer) => clearTimeout(timer));
    };
  }, [events, queryClient]);
}
