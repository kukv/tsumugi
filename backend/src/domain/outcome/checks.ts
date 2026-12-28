// PR のチェック(CI)のまとめ。

// 1 つのチェックの結果。
export type Result = "pending" | "success" | "failure";

// 時刻のゼロ値。まだ始まっていない実行の startedAt。
const zeroTime = new Date("0001-01-01T00:00:00Z").getTime();

// PR の 1 つのチェックの 1 回の実行。
export class Check {
  readonly name: string;
  readonly result: Result;
  readonly startedAt: Date;

  constructor(init: { readonly name: string; readonly result: Result; readonly startedAt?: Date }) {
    this.name = init.name;
    this.result = init.result;
    this.startedAt = init.startedAt ?? new Date(zeroTime);
  }

  // 待ち行列にあってまだ始まっていない実行かを返す。
  private queued(): boolean {
    return this.result === "pending" && this.startedAt.getTime() === zeroTime;
  }

  // この実行が o より新しい実行かを返す。待ち行列の実行は、始まったどの実行よりも新しい。
  newerThan(o: Check): boolean {
    if (this.queued() || o.queued()) return !o.queued();
    return this.startedAt.getTime() > o.startedAt.getTime();
  }
}

// PR のチェック全体のまとめ。
export type CI = "none" | "pending" | "success" | "failure";

// チェックをまとめる。失敗、実行中、成功の順に強い。
// 同じ名前のチェックは始まりがいちばん新しいものだけを見る(再実行で直った失敗を残さないため)。
export function summarize(checks: readonly Check[]): CI {
  const latest = new Map<string, Check>();
  for (const c of checks) {
    const prev = latest.get(c.name);
    if (prev === undefined || c.newerThan(prev)) latest.set(c.name, c);
  }
  if (latest.size === 0) return "none";
  let summary: CI = "success";
  for (const c of latest.values()) {
    if (c.result === "failure") return "failure";
    if (c.result === "pending") summary = "pending";
  }
  return summary;
}
