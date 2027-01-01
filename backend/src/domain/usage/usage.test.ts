import { describe, expect, test } from "bun:test";
import { Context, Plan, Window } from "./usage";

describe("TestContextIsHigh", () => {
  test("閾値ちょうどは高くない", () => {
    expect(new Context({ percent: 80 }).isHigh()).toBe(false);
  });
  test("閾値を超えると高い", () => {
    expect(new Context({ percent: 81 }).isHigh()).toBe(true);
  });
});

describe("TestPlanIsNewerThan", () => {
  const at = (iso: string) => new Plan({ windows: [], takenAt: new Date(iso) });
  test("後に取った値は新しい", () => {
    expect(at("2026-12-26T09:01:00Z").isNewerThan(at("2026-12-26T09:00:00Z"))).toBe(true);
  });
  test("同じ時刻と前の時刻は新しくない", () => {
    expect(at("2026-12-26T09:00:00Z").isNewerThan(at("2026-12-26T09:00:00Z"))).toBe(false);
    expect(at("2026-12-26T08:59:00Z").isNewerThan(at("2026-12-26T09:00:00Z"))).toBe(false);
  });
});

describe("枠の名前", () => {
  test.each([
    [300, "5h"],
    [1440, "1日"],
    [10080, "週"],
    [43200, "30日"],
    [90, "90分"],
    [0, "枠"],
    [undefined, "枠"],
  ])("%p 分は %s", (minutes, want) => {
    expect(new Window({ minutes, percent: 0 }).name()).toBe(want);
  });
});
