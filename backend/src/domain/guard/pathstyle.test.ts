import { describe, expect, test } from "bun:test";
import { quote } from "../errors";
import * as guard from "./guard";

describe("TestStyleOf", () => {
  const tests: { worktree: string; wantWindows: boolean }[] = [
    { worktree: "C:\\a", wantWindows: true },
    { worktree: "c:/a", wantWindows: true },
    { worktree: "\\\\srv\\share", wantWindows: true },
    { worktree: "/a", wantWindows: false },
    { worktree: "/c/a", wantWindows: false },
  ];
  for (const tt of tests) {
    test(quote(tt.worktree), () => {
      expect(guard.isWindows(guard.styleOf(tt.worktree))).toBe(tt.wantWindows);
    });
  }
});

describe("TestKeyWindows", () => {
  test("KeyWindows", () => {
    for (const p of ["C:\\Users\\Me\\WT", "c:/users/me/wt/", "/c/Users/me/wt", "C:/Users//me/./wt"]) {
      expect(guard.key(guard.styleWindows, p)).toBe("c:/users/me/wt");
    }
    expect(guard.key(guard.styleWindows, "/c")).toBe("c:/");
    // 小文字にするのは ASCII の A-Z だけ(K は U+212A KELVIN SIGN。strings.ToLower では k になる)
    expect(guard.key(guard.styleWindows, "C:\\t\\w\u212a\\x")).not.toBe(guard.key(guard.styleWindows, "C:\\t\\wk\\x"));
    expect(guard.key(guard.styleWindows, "C:\\T\\WK")).toBe(guard.key(guard.styleWindows, "C:\\t\\wk"));
    expect(guard.key(guard.styleUnix, "/A")).not.toBe(guard.key(guard.styleUnix, "/a"));
  });
});
