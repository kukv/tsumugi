import { describe, expect, test } from "bun:test";
import * as outcome from "./outcome";

const at = (hour: number, minute: number) => new Date(Date.UTC(2026, 11, 23, hour, minute));

describe("TestPick", () => {
  const since = at(12, 0);
  const pr = (number: number, state: outcome.State, createdAt: Date): outcome.PullRequest => ({
    number,
    url: "",
    title: "",
    state,
    review: "none",
    ci: "none",
    createdAt,
  });
  // want の 0 は「選ばない」
  const tests: [string, outcome.PullRequest[], number][] = [
    ["PR なし", [], 0],
    ["エージェントより前の PR は除く", [pr(3, "merged", at(11, 0))], 0],
    ["ちょうど同じ時刻の PR は残す", [pr(3, "open", since)], 3],
    ["前の PR を除いて選ぶ", [pr(3, "merged", at(13, 0)), pr(4, "open", at(14, 0))], 4],
    ["下書きは開いているので閉じたものより優先", [pr(5, "closed", at(14, 0)), pr(4, "draft", at(13, 0))], 4],
    ["開いているものが無ければ番号の大きいもの", [pr(3, "closed", at(13, 0)), pr(5, "merged", at(14, 0))], 5],
  ];
  for (const [name, prs, want] of tests) {
    test(name, () => {
      // 並びに依存しないことも確かめる。
      for (const list of [prs, prs.toReversed()]) {
        const got = outcome.pick(list, since);
        expect(got?.number ?? 0).toBe(want);
      }
    });
  }
});
