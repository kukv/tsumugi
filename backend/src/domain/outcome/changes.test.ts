import { describe, expect, test } from "bun:test";
import * as outcome from "./outcome";

describe("TestChangesCanOpenPullRequest", () => {
  test("ChangesCanOpenPullRequest", () => {
    // 未コミットの変更だけでは PR を作れない
    expect(new outcome.Changes({ uncommitted: 2 }).canOpenPullRequest()).toBe(false);
    expect(new outcome.Changes({ commits: 1 }).canOpenPullRequest()).toBe(true);
  });
});
