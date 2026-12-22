import { useSyncExternalStore } from "react";

// 書きかけの文をエージェントの ID ごとに持つ。Shell が 1 つ作って渡す。
// Shell の state にしないのは、1 文字打つたびに画面全体を描き直さないため。アプリを閉じると消える
export function createDrafts() {
  const texts = new Map<string, string>();
  const listeners = new Set<() => void>();
  const get = (agentId: string) => texts.get(agentId) ?? "";
  const set = (agentId: string, text: string) => {
    texts.set(agentId, text);
    listeners.forEach((listener) => listener());
  };
  return {
    get,
    set,
    // 送れた文を消す。返事を待つあいだに書き足していたら残す
    clearSent: (agentId: string, sent: string) => {
      if (get(agentId) === sent) set(agentId, "");
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type Drafts = ReturnType<typeof createDrafts>;

export function useDraft(drafts: Drafts, agentId: string): string {
  return useSyncExternalStore(drafts.subscribe, () => drafts.get(agentId));
}
