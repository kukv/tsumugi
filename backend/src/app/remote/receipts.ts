import type { Clock } from "./deps";
import type { LostReason } from "./wire";

export type Reply = { readonly result: unknown } | { readonly lost: LostReason };

const keepMs = 10 * 60_000;

// Receipts は、状態を変える要求を、同じ相手の同じ ID につき 1 回だけ流す。
// 結果は、終わってから 10 分覚える。ID はアプリが動いているあいだ覚える
// (忘れると、遅れて届いた再送をもう一度実行してしまう)。だから接続や受け付けのオフをまたいで 1 つだけ持つ。
export class Receipts {
  private readonly owners = new Map<string, Map<string, { reply: Promise<Reply> | undefined }>>();

  constructor(private readonly clock: Clock) {}

  // fn は reject しないこと。
  run(owner: string, id: string, fn: () => Promise<Reply>): Promise<Reply> {
    const known = this.owners.get(owner) ?? new Map<string, { reply: Promise<Reply> | undefined }>();
    this.owners.set(owner, known);
    const before = known.get(id);
    if (before !== undefined) return before.reply ?? Promise.resolve({ lost: "expired" });
    const reply = fn();
    const entry: { reply: Promise<Reply> | undefined } = { reply };
    known.set(id, entry);
    void reply.then(() => {
      this.clock.after(keepMs, () => {
        entry.reply = undefined;
      });
    });
    return reply;
  }
}
