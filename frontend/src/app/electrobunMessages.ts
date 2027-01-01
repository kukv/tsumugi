// bun から画面へのメッセージ(TsumugiRPC の webview.messages)を、名前ごとの購読者に配る。
// main.tsx が messages を Electroview.defineRPC の受け手に渡し、subscribe をイベントと窓の購読に渡す
import type { TsumugiRPC } from "../../../backend/src/rpc/schema";

// remoteTimelineChanged は、相手の会話の画面を入れるまで受けない
export type Messages = Omit<TsumugiRPC["webview"]["messages"], "remoteTimelineChanged">;

// name のメッセージを受け始め、やめる関数を返す
export type SubscribeMessages = <K extends keyof Messages>(
  name: K,
  listener: (payload: Messages[K]) => void,
) => () => void;

export function createMessageHub(): {
  messages: { [K in keyof Messages]: (payload: Messages[K]) => void };
  subscribe: SubscribeMessages;
} {
  const listeners = new Map<keyof Messages, Set<(payload: never) => void>>();
  const emit =
    <K extends keyof Messages>(name: K) =>
    (payload: Messages[K]) => {
      // 1 つの購読者が投げても、残りの購読者には配る(投げたものはログに残す)
      for (const listener of listeners.get(name) ?? []) {
        try {
          (listener as (p: Messages[K]) => void)(payload);
        } catch (err) {
          console.error("メッセージの購読者が投げました", { name, err });
        }
      }
    };
  return {
    // 型で 8 種類すべてを書かせる。足し忘れると tsc が落ちる
    messages: {
      agentEvent: emit("agentEvent"),
      agentStatus: emit("agentStatus"),
      agentActivities: emit("agentActivities"),
      taskChanged: emit("taskChanged"),
      attentionOpen: emit("attentionOpen"),
      windowFrame: emit("windowFrame"),
      remoteChanged: emit("remoteChanged"),
      remoteTasksChanged: emit("remoteTasksChanged"),
    },
    subscribe: (name, listener) => {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set);
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
  };
}
