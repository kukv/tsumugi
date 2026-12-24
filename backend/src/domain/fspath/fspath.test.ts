import { describe, expect, test } from "bun:test";
import path from "node:path";
import * as fspathtest from "../../fspathtest/fspathtest";
import { ValidationError } from "../errors";
import * as fspath from "./fspath";

describe("TestFspathNewAbs", () => {
  test("NewAbs", () => {
    expect(() => fspath.newAbs("relative")).toThrow(ValidationError);
    expect(() => fspath.newAbs("relative")).toThrow(
      '入力が正しくありません: 絶対パスを指定してください: "relative"',
    );
    const a = fspath.newAbs(fspathtest.path("/a/../b"));
    expect(a.toString()).toBe(fspathtest.path("/b"));
    expect(a.join("c", "d").toString()).toBe(fspathtest.path("/b/c/d"));
  });
});

describe("Review Focus", () => {
  test("末尾の区切りの有無が違っても同じパスとして等しく、Map でも引ける", () => {
    const withSlash = fspath.newAbs(fspathtest.path("/a/b/"));
    const without = fspath.newAbs(fspathtest.path("/a/b"));
    expect(withSlash.equals(without)).toBe(true);
    const m = new Map([[withSlash.toString(), "x"]]);
    expect(m.get(without.toString())).toBe("x");
  });

  test("違う値の値オブジェクトは toEqual でも等しくならない", () => {
    expect(fspath.newAbs(fspathtest.path("/a"))).not.toEqual(fspath.newAbs(fspathtest.path("/b")));
    expect(fspath.newAbs(fspathtest.path("/a"))).toEqual(fspath.newAbs(fspathtest.path("/a/")));
  });
});

describe("isAbs", () => {
  // Go の filepath.IsAbs(Windows)と同じく、ボリュームの無いものは絶対パスにしない
  const win32: [string, boolean][] = [
    ["C:\\a", true],
    ["c:/a", true],
    ["\\\\srv\\share\\x", true],
    ["//srv/share/x", true],
    ["\\a", false],
    ["/c/Users", false],
    ["C:", false],
    ["C:a", false],
    ["a\\b", false],
  ];
  for (const [raw, want] of win32) {
    test(`win32: ${JSON.stringify(raw)}`, () => {
      expect(fspath.isAbs(raw, path.win32)).toBe(want);
    });
  }

  const posix: [string, boolean][] = [
    ["/a", true],
    ["a", false],
    ["C:\\a", false],
  ];
  for (const [raw, want] of posix) {
    test(`posix: ${JSON.stringify(raw)}`, () => {
      expect(fspath.isAbs(raw, path.posix)).toBe(want);
    });
  }
});
