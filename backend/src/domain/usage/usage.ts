// プランの使用率と、セッションのコンテキストの使用率。
import type * as model from "../model/model";

export { type AutoPick, autoReason, type Excess, excessText, pickAuto, type SpawnNote, spawnNote } from "./auto";

// コンテキストの使用率が高いとみなす割合(%)。これを超えたら高い。
export const highContextPercent = 80;

// 長さから枠の名前を作るときの単位(分)。
const hour = 60;
const day = 24 * hour;
const week = 7 * day;

// Window はプランの使用率の 1 つの枠。
export class Window {
  // 枠の長さ(分)。分からなければ undefined。
  readonly minutes: number | undefined;
  // 使った割合(%)。
  readonly percent: number;
  // 枠が戻る時刻。分からなければ undefined。
  readonly resetsAt: Date | undefined;

  constructor(init: { readonly minutes: number | undefined; readonly percent: number; readonly resetsAt?: Date }) {
    this.minutes = init.minutes;
    this.percent = init.percent;
    this.resetsAt = init.resetsAt;
  }

  // 画面に出す枠の名前。長さから作る。
  name(): string {
    const m = this.minutes;
    if (m === undefined || m <= 0) return "枠";
    if (m === week) return "週";
    if (m % day === 0) return `${m / day}日`;
    if (m % hour === 0) return `${m / hour}h`;
    return `${m}分`;
  }

  // now までに枠が戻った(percent が古い)かを返す。戻る時刻が分からなければ false。
  hasReset(now: Date): boolean {
    return this.resetsAt !== undefined && this.resetsAt.getTime() <= now.getTime();
  }
}

// Plan はプランの使用率。取れた枠だけを持つ。
export class Plan {
  readonly windows: readonly Window[];
  // 割合とは別に、上限に達したと知らされたか。
  readonly limitReached: boolean;
  // 取った時刻。
  readonly takenAt: Date;

  constructor(init: { readonly windows: readonly Window[]; readonly limitReached?: boolean; readonly takenAt: Date }) {
    this.windows = init.windows;
    this.limitReached = init.limitReached ?? false;
    this.takenAt = init.takenAt;
  }

  // o より後に取った値かを返す。
  isNewerThan(o: Plan): boolean {
    return this.takenAt.getTime() > o.takenAt.getTime();
  }
}

// AI ごとのプランの使用率。取れていない AI は入れない。
export type Plans = ReadonlyMap<model.AI, Plan>;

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
