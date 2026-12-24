import { describe, expect, test } from "bun:test";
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
});
