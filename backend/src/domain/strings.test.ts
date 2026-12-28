import { describe, expect, test } from "bun:test";
import { quote } from "./errors";
import { compare, equalFold, fileNameKey, isSpace, toLower, trimSpace } from "./strings";

// 期待する値は、Go 1.27(Unicode 17.0.0)の strings / unicode で実際に出したもの。

describe("equalFold", () => {
  const cases: [string, string, boolean][] = [
    ["\u0130", "i", false],
    ["\u0130", "I", false],
    ["\u0131", "I", false],
    ["\u0131", "i", false],
    ["\u0130", "\u0131", false],
    ["K", "k", true],
    ["\u212a", "k", true],
    ["\u212a", "K", true],
    ["Kelvin", "\u212aELVIN", true],
    ["\u017f", "s", true],
    ["\u017f", "S", true],
    ["\u03c3", "\u03c2", true],
    ["\u03a3", "\u03c2", true],
    ["\u00df", "\u1e9e", true],
    ["\u00df", "SS", false],
    ["Stra\u00dfe", "STRA\u1e9eE", true],
    ["\u1fd3", "\u0390", true],
    ["\u1fe3", "\u03b0", true],
    ["\ufb05", "\ufb06", true],
    ["Go", "GO", true],
    ["\u0085", "\u0085", true],
    ["\ufeff", "\ufeff", true],
  ];
  for (const [a, b, want] of cases) {
    test(`${quote(a)} ${quote(b)}`, () => {
      expect(equalFold(a, b)).toBe(want);
      expect(equalFold(b, a)).toBe(want);
    });
  }
});

// 期待する値は、macOS の APFS で実際にファイルを作って確かめたもの。
describe("fileNameKey", () => {
  const cases: [string, string, boolean][] = [
    ["Fix", "fIX", true],
    ["\u304c", "\u304b\u3099", true],
    ["\u00c9", "e\u0301", true],
    ["stra\u00dfe", "STRASSE", true],
    ["\u1e9e", "\u00df", true],
    ["\ufb01", "FI", true],
    ["\u03c2", "\u03a3", true],
    ["\u0130", "i\u0307", true],
    ["\u0130", "i", false],
    ["\u0131", "I", false],
    ["\uff21", "A", false],
    ["\u304b", "\u304c", false],
  ];
  for (const [a, b, want] of cases) {
    test(`${quote(a)} ${quote(b)}`, () => {
      expect(fileNameKey(a) === fileNameKey(b)).toBe(want);
    });
  }
});

describe("toLower", () => {
  const cases: [string, string][] = [
    ["\u0130", "i"],
    ["I\u0130\u0131", "ii\u0131"],
    ["\u212a", "k"],
    ["\u212a\u0130", "ki"],
    ["\u017f", "\u017f"],
    ["\u0391\u03a3", "\u03b1\u03c3"],
    ["\u1e9e", "\u00df"],
    ["ABC", "abc"],
  ];
  for (const [s, want] of cases) {
    test(quote(s), () => {
      expect(toLower(s)).toBe(want);
    });
  }
});

describe("trimSpace", () => {
  const cases: [string, string][] = [
    ["\u0085a\u0085", "a"],
    ["\ufeffa\ufeff", "\ufeffa\ufeff"],
    [" \t\u3000a b\u00a0\n", "a b"],
    ["\u200ba\u200b", "\u200ba\u200b"],
    ["\u2028x\u205f", "x"],
  ];
  for (const [s, want] of cases) {
    test(quote(s), () => {
      expect(trimSpace(s)).toBe(want);
    });
  }

  test("isSpace は U+0085 を含み U+FEFF を含まない", () => {
    expect(isSpace("\u0085")).toBe(true);
    expect(isSpace("\ufeff")).toBe(false);
  });
});

describe("compare", () => {
  const cases: [string, string, number][] = [
    ["\u{1f600}", "\ue000", 1],
    ["a", "ab", -1],
    ["b", "a", 1],
    ["\u0130", "i", 1],
    ["x", "x", 0],
  ];
  for (const [a, b, want] of cases) {
    test(`${quote(a)} ${quote(b)}`, () => {
      expect(Math.sign(compare(a, b))).toBe(want);
    });
  }
});
