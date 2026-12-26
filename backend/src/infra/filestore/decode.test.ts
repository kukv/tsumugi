import { describe, expect, test } from "bun:test";
import * as decode from "./decode";

describe("TestBoolOr", () => {
  test("無い項目と null は既定値", () => {
    for (const dflt of [true, false]) {
      expect(decode.boolOr({}, "x", dflt, "row")).toBe(dflt);
      expect(decode.boolOr({ x: null }, "x", dflt, "row")).toBe(dflt);
    }
  });

  test("真偽値はそのまま読み、名前は大文字と小文字を区別しない", () => {
    expect(decode.boolOr({ x: false }, "x", true, "row")).toBe(false);
    expect(decode.boolOr({ X: true }, "x", false, "row")).toBe(true);
  });

  test("真偽値でなければ投げる", () => {
    expect(() => decode.boolOr({ x: "no" }, "x", true, "row")).toThrow(
      "json: cannot unmarshal string into Go value row.x of type bool",
    );
  });
});
