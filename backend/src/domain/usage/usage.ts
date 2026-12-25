// プランの使用率(5 時間と週の枠)と、セッションのコンテキストの使用率。
import type { Maybe } from "../maybe";

// コンテキストの使用率が高いとみなす割合(%)。これを超えたら高い。
export const highContextPercent = 80;

// Window はプランの使用率の 1 つの枠。
export class Window {
  // 使った割合(%)。
  readonly percent: number;
  // 枠が戻る時刻。分からなければ ok が false。
  readonly resetsAt: Maybe<Date>;

  constructor(init: { readonly percent: number; readonly resetsAt?: Maybe<Date> }) {
    this.percent = init.percent;
    this.resetsAt = init.resetsAt ?? { ok: false };
  }
}

// Plan はプランの使用率。取れた枠だけを持つ。
export class Plan {
  readonly fiveHour: Maybe<Window>;
  readonly weekly: Maybe<Window>;
  // 取った時刻。
  readonly takenAt: Date;

  constructor(init: { readonly fiveHour?: Maybe<Window>; readonly weekly?: Maybe<Window>; readonly takenAt: Date }) {
    this.fiveHour = init.fiveHour ?? { ok: false };
    this.weekly = init.weekly ?? { ok: false };
    this.takenAt = init.takenAt;
  }

  // o より後に取った値かを返す。
  isNewerThan(o: Plan): boolean {
    return this.takenAt.getTime() > o.takenAt.getTime();
  }
}

// Context はセッションのコンテキストの使用率。上限は自動圧縮の枠。
export class Context {
  // 使った割合(%)。上限を超えると 100 を超える(切り詰めない)。
  readonly percent: number;
  readonly tokens: number;
  readonly maxTokens: number;

  constructor(init: { readonly percent: number; readonly tokens?: number; readonly maxTokens?: number }) {
    this.percent = init.percent;
    this.tokens = init.tokens ?? 0;
    this.maxTokens = init.maxTokens ?? 0;
  }

  // 使用率が高い(highContextPercent を超えた)かを返す。
  isHigh(): boolean {
    return this.percent > highContextPercent;
  }
}
