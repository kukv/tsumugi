import { describe, expect, test } from "bun:test";
import * as outcome from "./outcome";

const at = (hour: number, minute: number) => new Date(Date.UTC(2026, 11, 23, hour, minute));

describe("TestSummarize", () => {
  const check = (name: string, result: outcome.Result, startedAt?: Date) =>
    new outcome.Check({ name, result, startedAt });
  const tests: [string, outcome.Check[], outcome.CI][] = [
    ["チェックなし", [], outcome.ciNone],
    [
      "すべて成功",
      [check("test", outcome.resultSuccess, at(10, 0)), check("lint", outcome.resultSuccess, at(10, 0))],
      outcome.ciSuccess,
    ],
    [
      "1 つでも実行中",
      [check("test", outcome.resultSuccess, at(10, 0)), check("lint", outcome.resultPending, at(10, 0))],
      outcome.ciPending,
    ],
    [
      "失敗は実行中より強い",
      [check("test", outcome.resultPending, at(10, 0)), check("lint", outcome.resultFailure, at(10, 0))],
      outcome.ciFailure,
    ],
    [
      "再実行で直った失敗は残さない",
      [check("test", outcome.resultFailure, at(10, 0)), check("test", outcome.resultSuccess, at(10, 5))],
      outcome.ciSuccess,
    ],
    [
      "待ち行列の再実行は古い失敗より新しい",
      [check("test", outcome.resultFailure, at(10, 0)), check("test", outcome.resultPending)],
      outcome.ciPending,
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
