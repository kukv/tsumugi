import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useApp } from "../../app/AppProviders";
import { queryKeys } from "../../app/queryKeys";

let visits = 0;

// つながっている相手の会話。変化は useAgentEvents が取り直す。
// 開くたびに頼み直す(答える側は最後に頼まれた会話の変化だけを知らせるので、使い回すと届かなくなる)
export function useRemoteTimeline(peerId: string, agentId: string) {
  const { api } = useApp();
  const [visit] = useState(() => ++visits);
  return useQuery({
    queryKey: queryKeys.remoteTimeline(peerId, agentId, visit),
    queryFn: () => api.remoteTimeline(peerId, agentId),
    // 離れた会話の中身をメモリに残さない
    gcTime: 0,
  });
}
