import { describe, expect, test } from "bun:test";
import type * as model from "../model/model";
import { type AutoPick, type Excess, Plan, pickAuto, Window } from "./usage";

const now = new Date("2027-01-02T09:00:00Z");
const past = now;
const future = new Date(now.getTime() + 1);

const win = (percent: number, resetsAt?: Date) => new Window({ minutes: 300, percent, resetsAt });
const plan = (windows: readonly Window[], limitReached = false) =>
  new Plan({ windows, limitReached, takenAt: new Date(0) });

function pick(claude: Plan | undefined, openai: Plan | undefined, enabled: readonly model.AI[] = ["claude", "openai"]) {
  const plans = new Map<model.AI, Plan>();
  if (claude !== undefined) plans.set("claude", claude);
  if (openai !== undefined) plans.set("openai", openai);
  return pickAuto({ enabled: new Set(enabled), preferred: "claude", threshold: 80, plans, now });
}

describe("pickAuto", () => {
  test("オンの AI が 1 つなら、優先でなくても、超えていても、それを使う", () => {
    expect(pick(undefined, plan([win(100)]), ["openai"])).toEqual({ kind: "only", ai: "openai" });
  });

  test("優先する AI が超えていなければ、もう一方のほうが空いていても優先する AI を使う", () => {
    expect(pick(plan([win(80)]), plan([win(1)]))).toEqual({ kind: "preferred", ai: "claude" });
    expect(pick(undefined, plan([win(1)]))).toEqual({ kind: "preferred", ai: "claude" });
  });

  test("優先する AI のどれかの枠が閾値を超えたら、一番大きい枠を理由にもう一方を使う", () => {
    const excess: Excess = { kind: "threshold", window: win(95) };
    const want: AutoPick = { kind: "fallback", ai: "openai", preferred: "claude", excess };
    const claude = plan([win(81), win(95), win(10)]);
    expect(pick(claude, plan([win(80)]))).toEqual(want);
    expect(pick(claude, undefined)).toEqual(want);
  });

  test("上限に達した印か 100% の枠があれば、上限を理由にする", () => {
    for (const claude of [plan([], true), plan([win(10)], true), plan([win(100)])]) {
      expect(pick(claude, undefined)).toMatchObject({ kind: "fallback", excess: { kind: "limit" } });
    }
  });

  test("両方超えていたら、それぞれの理由を添えて利用者に確かめる", () => {
    expect(pick(plan([win(81)]), plan([], true))).toEqual({
      kind: "confirm",
      preferred: "claude",
      excesses: new Map<model.AI, Excess>([
        ["claude", { kind: "threshold", window: win(81) }],
        ["openai", { kind: "limit" }],
      ]),
    });
  });

  test("リセットの時刻を過ぎた枠は除き、過ぎた枠が 1 つでもあれば上限の印も見ない", () => {
    expect(pick(plan([win(100, past)]), undefined).kind).toBe("preferred");
    expect(pick(plan([win(100, past), win(10, future)], true), undefined).kind).toBe("preferred");
    // 過ぎていない枠は、そのまま見る
    expect(pick(plan([win(100, past), win(81, future)], true), undefined)).toMatchObject({
      kind: "fallback",
      excess: { kind: "threshold", window: win(81, future) },
    });
    expect(pick(plan([win(10, future)], true), undefined).kind).toBe("fallback");
  });
});
