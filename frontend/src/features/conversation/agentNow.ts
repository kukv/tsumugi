import type { ItemView } from "../../api/client";

// 「いま」の欄に出す、エージェントの今の様子
export type AgentNow = {
  running: string | null;
  permission: { requestId: string; toolName: string; input: string } | null;
  question: string | null;
};

// 後ろから探した最初の要素(lib が findLast を持たないので自前)
function lastOf<T>(list: T[], match: (v: T) => boolean): T | undefined {
  for (let i = list.length - 1; i >= 0; i--) if (match(list[i])) return list[i];
  return undefined;
}

// 時系列から、いま動いている作業と、待っている許可・質問を読む(見た目のまとめなので TS で行う)
export function agentNow(items: ItemView[]): AgentNow {
  const perm = lastOf(items, (i) => i.kind === "permission" && i.permission === "pending");
  const question = lastOf(items, (i) => i.kind === "question" && i.permission === "pending");
  const last = items[items.length - 1];
  const running = last?.kind === "work" ? (lastOf(last.tools, (t) => !t.done)?.label ?? null) : null;
  return {
    running,
    permission: perm ? { requestId: perm.requestId, toolName: perm.toolName, input: perm.input } : null,
    question: question?.questions[0]?.text ?? null,
  };
}
