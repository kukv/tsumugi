import { useMutation } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import type { RemoteDrafts } from "./remoteDrafts";

type Variables = { key: string; peerId: string; agentId: string; text: string; sendId: string };

// 下書きの文を 1 回だけ送り、結果を下書きに入れる。自動では送り直さない。
// 記録された文は、相手の知らせで会話を取り直すと出る
export function useSendRemote(drafts: RemoteDrafts, peerId: string, agentId: string) {
  const { api } = useApp();
  const key = JSON.stringify([peerId, agentId]);
  const send = useMutation({
    retry: false,
    mutationFn: (v: Variables) => api.sendRemote(v.peerId, v.agentId, v.text, v.sendId),
    onSuccess: (kind, v) => drafts.finish(v.key, { kind }),
    onError: (e, v) => drafts.finish(v.key, { kind: "failed", message: errorMessage(e) }),
  });
  return {
    key,
    send: () => {
      const attempt = drafts.start(key);
      if (attempt) send.mutate({ key, peerId, agentId, ...attempt });
    },
  };
}
