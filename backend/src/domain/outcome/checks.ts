// PR のチェック(CI)のまとめ(Go の internal/domain/outcome/checks.go に当たる)。

// 1 つのチェックの結果。
export type Result = "pending" | "success" | "failure";

export const resultPending: Result = "pending";
export const resultSuccess: Result = "success";
export const resultFailure: Result = "failure";

export function isResultPending(r: Result): boolean {
  return r === resultPending;
}
export function isResultSuccess(r: Result): boolean {
  return r === resultSuccess;
}
export function isResultFailure(r: Result): boolean {
  return r === resultFailure;
}

// Go の time.Time のゼロ値。まだ始まっていない実行の startedAt。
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
    return isResultPending(this.result) && this.startedAt.getTime() === zeroTime;
  }

  // この実行が o より新しい実行かを返す。待ち行列の実行は、始まったどの実行よりも新しい。
  newerThan(o: Check): boolean {
    if (this.queued() || o.queued()) return !o.queued();
    return this.startedAt.getTime() > o.startedAt.getTime();
  }
}

// PR のチェック全体のまとめ。
export type CI = "none" | "pending" | "success" | "failure";

export const ciNone: CI = "none";
export const ciPending: CI = "pending";
export const ciSuccess: CI = "success";
export const ciFailure: CI = "failure";

export function isCINone(c: CI): boolean {
  return c === ciNone;
}
export function isCIPending(c: CI): boolean {
  return c === ciPending;
}
export function isCISuccess(c: CI): boolean {
  return c === ciSuccess;
}
export function isCIFailure(c: CI): boolean {
  return c === ciFailure;
}

// チェックをまとめる。失敗、実行中、成功の順に強い。
// 同じ名前のチェックは始まりがいちばん新しいものだけを見る(再実行で直った失敗を残さないため)。
export function summarize(checks: readonly Check[]): CI {
  const latest = new Map<string, Check>();
  for (const c of checks) {
    const prev = latest.get(c.name);
    if (prev === undefined || c.newerThan(prev)) latest.set(c.name, c);
  }
  if (latest.size === 0) return ciNone;
  let summary = ciSuccess;
  for (const c of latest.values()) {
    if (isResultFailure(c.result)) return ciFailure;
    if (isResultPending(c.result)) summary = ciPending;
  }
  return summary;
}
