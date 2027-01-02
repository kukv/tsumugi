import { useSyncExternalStore } from "react";

export type SendResult = { kind: "sent" } | { kind: "unknown" } | { kind: "failed"; message: string };

// 最後に試した文と、その送信の ID
type Attempt = { text: string; sendId: string };

export type RemoteDraft = {
  text: string;
  sending: boolean;
  attempt: Attempt | undefined;
  result: SendResult | undefined;
};

const empty: RemoteDraft = { text: "", sending: false, attempt: undefined, result: undefined };

// 相手は ID で 2 度目を見分けるので、アプリを開き直しても重ならない値にする。
// randomUUID は、画面の読み込み方によっては使えない
const newSendId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

// 相手への書きかけを、相手とエージェントの組ごとに持つ。Shell が 1 つ作って渡す(手元の drafts と同じ理由)。
// 返事は、会話を移ったり切れたりしたあとに届くので、結果も部品でなくここに入れる
export function createRemoteDrafts() {
  const drafts = new Map<string, RemoteDraft>();
  const listeners = new Set<() => void>();
  const get = (key: string) => drafts.get(key) ?? empty;
  const put = (key: string, next: RemoteDraft) => {
    drafts.set(key, next);
    listeners.forEach((listener) => listener());
  };
  return {
    get,
    write: (key: string, text: string) => put(key, { ...get(key), text, result: undefined }),
    // 送り始める。返事を待っている間は undefined
    start: (key: string): Attempt | undefined => {
      const draft = get(key);
      if (draft.sending) return undefined;
      const attempt = draft.attempt?.text === draft.text ? draft.attempt : { text: draft.text, sendId: newSendId() };
      put(key, { ...draft, sending: true, attempt, result: undefined });
      return attempt;
    },
    finish: (key: string, result: SendResult) => {
      const draft = get(key);
      // 受け付けられたら覚えを消す。返事を待つ間に書き足した文は残す
      const sent = result.kind === "sent";
      put(key, {
        text: sent && draft.text === draft.attempt?.text ? "" : draft.text,
        sending: false,
        attempt: sent ? undefined : draft.attempt,
        result,
      });
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type RemoteDrafts = ReturnType<typeof createRemoteDrafts>;

export function useRemoteDraft(drafts: RemoteDrafts, key: string): RemoteDraft {
  return useSyncExternalStore(drafts.subscribe, () => drafts.get(key));
}
