import { expect, test } from "bun:test";
import { isTestSide } from "./paths";

test.each([
  "docs/fixtures/claude-2.1.353-init.json",
  "backend/src/infra/github/testdata/a.json",
  "backend/src/app/task/tasktest/fake.ts",
  "frontend/src/testing/api.ts",
  "backend/src/domain/a.test.ts",
])("修正前に戻すとき、%s は PR のものを残す", (path) => {
  expect(isTestSide(path)).toBe(true);
});

test.each(["docs/design.md", "backend/src/domain/a.ts", "backend/scripts/release.ts", "bun.lock"])(
  "修正前に戻すとき、%s も戻す",
  (path) => {
    expect(isTestSide(path)).toBe(false);
  },
);
// 一時の変更
