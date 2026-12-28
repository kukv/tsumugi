// 記録と画面の項目を、テストで短く書くための補助。
import type * as timeline from "../domain/timeline/timeline";

type EventOf<K> = Extract<timeline.Event, { kind: K }>;
type MarkKind = timeline.MarkEvent["kind"];
type Rest<K> = Partial<Omit<K extends MarkKind ? timeline.MarkEvent : EventOf<K>, "kind">>;

// 必ず要る項目の、書かなかったときの値。
const blanks: { readonly [K in timeline.Kind]: Rest<K> } = {
  session: { sessionID: "" },
  message: { role: undefined, text: "" },
  tool_use: { toolUseID: "", toolName: "", input: undefined },
  tool_result: { toolUseID: "", output: "", isError: false },
  permission_request: { requestID: "", toolName: "", input: undefined },
  permission_resolved: { requestID: "", outcome: undefined },
  turn_end: { text: "", isError: false },
  error: { text: "" },
  rewrite: { messageID: "" },
  notice_sent: { messageID: "" },
  compacted: {},
  cleared: {},
  session_lost: {},
};

// event は記録を作る。書かなかった項目は空の値、時刻は決まった古い時刻になる。
export function event<K extends timeline.Kind>(
  init: { readonly kind: K } & Rest<K>,
): K extends MarkKind ? timeline.MarkEvent : EventOf<K> {
  return { at: new Date("0001-01-01T00:00:00Z"), ...blanks[init.kind], ...init } as ReturnType<typeof event<K>>;
}

type Keys<T> = T extends unknown ? keyof T : never;
type Field<T, K> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;

// Open は、どの種類の項目も読める判別共用体。その種類に無い項目は undefined。
export type Open<T> = T & { readonly [K in Keys<T>]?: Field<T, K> };

// open は、種類で絞らずに項目を読めるようにする。
export function open<T extends timeline.Event | timeline.Item>(xs: readonly T[]): Open<T>[] {
  return xs as Open<T>[];
}
