import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import type { AnswerInput } from "../../api/client";
import { useApp } from "../../app/AppProviders";
import { showErrorNotice } from "../../app/notice";
import { queryKeys } from "../../app/queryKeys";
import { useRefreshTree } from "../workspace/useTree";
import type { DraftFile, Drafts } from "./drafts";

// 会話に何かを送ったあとの取り直し(時系列と、状態の変わるツリー)。待たない
function useRefreshConversation(agentId: string) {
  const queryClient = useQueryClient();
  const refreshTree = useRefreshTree();
  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.timeline(agentId) });
    void refreshTree();
  };
}

const sendKey = (agentId: string) => ["send", agentId];

export function useSend(agentId: string, drafts: Drafts) {
  const { api } = useApp();
  const refresh = useRefreshConversation(agentId);
  return useMutation({
    mutationKey: sendKey(agentId),
    mutationFn: (draft: { text: string; files: DraftFile[] }) =>
      api.send(
        agentId,
        // 添付だけなら、空白だけの文は送らない
        draft.text.trim() === "" ? "" : draft.text,
        draft.files.flatMap((f) => (f.view ? [f.view.id] : [])),
      ),
    onSuccess: (_, draft) => {
      // 送ったものだけを消す(返事を待つあいだに、欄の文と添付は変わっていることがある)
      drafts.clearSent(agentId, draft.text, draft.files);
      refresh();
    },
  });
}

// 書きかけは会話を移って戻っても残るので、移る前に送った返事を待っているかも見る(同じ文を 2 回送らない)
export function useSending(agentId: string): boolean {
  return useIsMutating({ mutationKey: sendKey(agentId) }) > 0;
}

export function useInterrupt(agentId: string) {
  const { api } = useApp();
  const refreshTree = useRefreshTree();
  return useMutation({
    mutationFn: () => api.interrupt(agentId),
    onSuccess: () => void refreshTree(),
    onError: showErrorNotice,
  });
}

// 自分の発言を書き直して送る
export function useRewrite(agentId: string, messageId: string, onSent: () => void) {
  const { api } = useApp();
  const refresh = useRefreshConversation(agentId);
  return useMutation({
    mutationFn: (text: string) => api.rewrite(agentId, messageId, text),
    onSuccess: () => {
      onSent();
      refresh();
    },
  });
}

// 許可の確認に答える(mutate には許可するかを渡す)。質問をスキップするときは false を渡す
export function useRespondPermission(agentId: string, requestId: string) {
  const { api } = useApp();
  const refresh = useRefreshConversation(agentId);
  return useMutation({
    mutationFn: (allow: boolean) => api.respondPermission(agentId, requestId, allow),
    onSuccess: refresh,
  });
}

export function useAnswerQuestion(agentId: string, requestId: string) {
  const { api } = useApp();
  const refresh = useRefreshConversation(agentId);
  return useMutation({
    mutationFn: (answers: AnswerInput[]) => api.answerQuestion(agentId, requestId, answers),
    onSuccess: refresh,
  });
}
