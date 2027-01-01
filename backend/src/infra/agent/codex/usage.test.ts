import { describe, expect, test } from "bun:test";
import * as usage from "../../../domain/usage/usage";
import { planOf } from "./usage";

const takenAt = new Date("2027-01-02T09:00:00Z");
const primary = { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_798_884_000 };

describe("planOf", () => {
  test("ある枠だけを、長さと戻る時刻つきで読む", () => {
    const secondary = { usedPercent: 7, windowDurationMins: null, resetsAt: null };
    expect(planOf({ rateLimits: { primary, secondary } }, takenAt)).toEqual(
      new usage.Plan({
        windows: [
          new usage.Window({ minutes: 300, percent: 42, resetsAt: new Date("2027-01-02T10:00:00Z") }),
          new usage.Window({ minutes: undefined, percent: 7 }),
        ],
        takenAt,
      }),
    );
    expect(planOf({ rateLimits: { primary: null, secondary: primary } }, takenAt)?.windows).toHaveLength(1);
    expect(planOf({ rateLimits: { primary: { windowDurationMins: 300 } } }, takenAt)?.windows).toEqual([]);
  });

  test.each([
    { name: "上限の種類がある", res: { rateLimits: { rateLimitReachedType: "rate_limit_reached" } }, want: true },
    { name: "支出の上限に達した", res: { rateLimits: { spendControlReached: true } }, want: true },
    { name: "ふだんの利用を断られた", res: { rateLimits: {}, ordinaryUsageAllowed: false }, want: true },
    {
      name: "どれも null",
      res: { rateLimits: { rateLimitReachedType: null, spendControlReached: null }, ordinaryUsageAllowed: null },
      want: false,
    },
  ])("上限に達したか: $name", ({ res, want }) => {
    expect(planOf(res, takenAt)?.limitReached).toBe(want);
  });

  test("rateLimits を読めなければ undefined", () => {
    for (const res of [undefined, null, {}, { rateLimits: null }, { rateLimits: [] }]) {
      expect(planOf(res, takenAt)).toBeUndefined();
    }
  });
});
