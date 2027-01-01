import { describe, expect, test } from "bun:test";
import * as model from "../model/model";
import { type AutoPick, autoReason, type Excess, excessText, Plan, pickAuto, spawnNote, Window } from "./usage";

const now = new Date("2027-01-02T09:00:00Z");
const past = now;
const future = new Date(now.getTime() + 1);

const win = (percent: number, resetsAt?: Date) => new Window({ minutes: 300, percent, resetsAt });
const plan = (windows: readonly Window[], limitReached = false) =>
  new Plan({ windows, limitReached, takenAt: new Date(0) });

function pick(claude: Plan | undefined, openai: Plan | undefined) {
  const plans = new Map<model.AI, Plan>();
  if (claude !== undefined) plans.set("claude", claude);
  if (openai !== undefined) plans.set("openai", openai);
  return pickAuto({ enabled: new Set(model.ais), preferred: "claude", threshold: 80, plans, now });
}

describe("pickAuto", () => {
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

describe("spawnNote", () => {
  const lost = "設定したモデルが一覧に無いため、既定のモデルを使います";

  test("使用率で選んだら、理由に作業の種類を足す", () => {
    const by = { kind: "usage", reason: "理由" } as const;
    const both = (text: string) => ({ notice: text, result: text });
    expect(spawnNote(by, undefined, false)).toEqual(both("理由"));
    expect(spawnNote(by, "design", false)).toEqual(both("理由。作業の種類は「設計」です"));
    expect(spawnNote(by, "design", true)).toEqual(both(`理由。作業の種類は「設計」です。${lost}`));
  });

  test("オンの AI が 1 つなら、作業の種類だけを伝え、種類が無ければ何も伝えない", () => {
    const by = { kind: "only" } as const;
    const text = "作業の種類「レビュー」で作りました";
    expect(spawnNote(by, "review", false)).toEqual({ notice: text, result: text });
    expect(spawnNote(by, "review", true).notice).toBe(`${text}。${lost}`);
    expect(spawnNote(by, undefined, false)).toEqual({ notice: undefined, result: undefined });
  });

  test("リードが AI を指定したら、表のモデルを使えなかったことを結果でだけ伝える", () => {
    const by = { kind: "asked" } as const;
    expect(spawnNote(by, "design", false)).toEqual({ notice: undefined, result: undefined });
    expect(spawnNote(by, "design", true)).toEqual({ notice: undefined, result: lost });
  });
});

describe("文", () => {
  const over = (percent: number, minutes: number): Excess => ({
    kind: "threshold",
    window: new Window({ minutes, percent }),
  });

  test("選んだ AI と理由。今の使用率は書かない", () => {
    expect(autoReason(pick(undefined, undefined), 80)).toBe("自動で Claude を選びました（優先する AI）");
    expect(autoReason(pick(plan([win(92)]), undefined), 80)).toBe(
      "自動で OpenAI を選びました（Claude の使用率が 80% を超えたため）",
    );
    expect(autoReason(pick(plan([], true), undefined), 80)).toBe(
      "自動で OpenAI を選びました（Claude が上限に達したため）",
    );
    expect(autoReason(pick(plan([win(92)]), plan([], true)), 80)).toBe(
      "自動で Claude を選びました（どの AI も使用率が高いため、確認のうえで作成）",
    );
  });

  test.each<[Excess, Excess, string]>([
    [over(92, 10080), { kind: "limit" }, "Claude の週の使用率が 92%、OpenAI は上限に達しています"],
    [{ kind: "limit" }, over(85.4, 300), "Claude は上限に達していて、OpenAI の5hの使用率が 85% です"],
  ])("両方超えたときの、AI ごとの使用率", (claude, openai, want) => {
    expect(
      excessText(
        new Map<model.AI, Excess>([
          ["claude", claude],
          ["openai", openai],
        ]),
      ),
    ).toBe(want);
  });
});
