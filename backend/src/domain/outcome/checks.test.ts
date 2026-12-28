import { describe, expect, test } from "bun:test";
import * as outcome from "./outcome";

const at = (hour: number, minute: number) => new Date(Date.UTC(2026, 11, 23, hour, minute));

describe("TestSummarize", () => {
  const check = (name: string, result: outcome.Result, startedAt?: Date) =>
    new outcome.Check({ name, result, startedAt });
  const tests: [string, outcome.Check[], outcome.CI][] = [
    ["チェックなし", [], "none"],
    ["すべて成功", [check("test", "success", at(10, 0)), check("lint", "success", at(10, 0))], "success"],
    ["1 つでも実行中", [check("test", "success", at(10, 0)), check("lint", "pending", at(10, 0))], "pending"],
    ["失敗は実行中より強い", [check("test", "pending", at(10, 0)), check("lint", "failure", at(10, 0))], "failure"],
    [
      "再実行で直った失敗は残さない",
      [check("test", "failure", at(10, 0)), check("test", "success", at(10, 5))],
      "success",
    ],
    [
      "待ち行列の再実行は古い失敗より新しい",
      [check("test", "failure", at(10, 0)), check("test", "pending")],
      "pending",
    ],
  ];
  for (const [name, checks, want] of tests) {
    test(name, () => {
      // 並びに依存しないことも確かめる。
      for (const cs of [checks, checks.toReversed()]) {
        expect(outcome.summarize(cs)).toBe(want);
      }
    });
  }
});
