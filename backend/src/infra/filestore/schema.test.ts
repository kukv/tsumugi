import { describe, expect, test } from "bun:test";
import * as schema from "./schema";

describe("時刻", () => {
  test.each([
    ["2026-06-01T01:02:03Z", "2026-06-01T01:02:03Z"],
    ["2026-06-01T01:02:03.450Z", "2026-06-01T01:02:03.45Z"],
    ["2026-06-01T10:02:03.999999999+09:00", "2026-06-01T01:02:03.999Z"],
    // Date にそのまま渡すと 970 ミリ秒になる
    ["2026-06-01T01:02:03.0970010049Z", "2026-06-01T01:02:03.097Z"],
  ])("%s", (raw, want) => {
    expect(schema.parse(schema.time, raw)).toBe(want);
  });

  test.each(["2026-06-01", "2026-02-30T00:00:00Z", "2026-06-01T24:00:00Z", "2026-06-01T01:02:03"])(
    "%s は読まない",
    (raw) => {
      expect(() => schema.parse(schema.time, raw)).toThrow("Invalid ISO datetime");
    },
  );
});

test("違う所が 2 つ以上あれば全部を並べ、元のエラーを持つ", () => {
  const row = schema.row({ name: schema.text, tags: schema.list(schema.text) });
  let err: unknown;
  try {
    schema.parse(row, { name: 5, tags: ["a", true] });
  } catch (e) {
    err = e;
  }
  expect((err as Error).message).toBe(
    "name: Invalid input: expected string, received number、tags.1: Invalid input: expected string, received boolean",
  );
  expect((err as Error).cause).toBeInstanceOf(Error);
});
