import { describe, expect, test } from "bun:test";
import { newUUIDv7, parseUUID, uuidV7Time } from "./id";

const canonical = "0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b";

// Go の uuid.Parse(github.com/google/uuid)と同じ書き方を受け付ける。
describe("parseUUID", () => {
  const accepted: [string, string][] = [
    ["36 文字", canonical],
    ["大文字", canonical.toUpperCase()],
    ["urn:uuid: 付き", `urn:uuid:${canonical}`],
    ["URN:UUID: 付き(大文字)", `URN:UUID:${canonical}`],
    ["{} で囲む", `{${canonical}}`],
    ["32 文字の 16 進", canonical.replaceAll("-", "")],
  ];
  for (const [name, raw] of accepted) {
    test(`受け付ける: ${name}`, () => {
      expect(parseUUID(raw)).toBe(canonical);
    });
  }

  const rejected: [string, string][] = [
    ["空", ""],
    ["短い", canonical.slice(1)],
    ["ハイフンの位置が違う", "0190a1b2c-3d4-7e5f-8a6b-7c8d9e0f1a2b"],
    ["16 進でない文字", canonical.replace("0", "g")],
    ["urn の前置きが違う", `urn:uuix:${canonical}`],
    ["32 文字に 16 進でない文字", canonical.replaceAll("-", "").replace("0", "z")],
    ["前後に空白", ` ${canonical}`],
    ["全角の数字", canonical.replace("0", "０")],
  ];
  for (const [name, raw] of rejected) {
    test(`受け付けない: ${name}`, () => {
      expect(() => parseUUID(raw)).toThrow();
    });
  }

  test("エラーの文は入力を Go の %q と同じに逃がす", () => {
    expect(() => parseUUID("a\x7fb")).toThrow(new Error('UUID の形が正しくありません: "a\\x7fb"'));
  });
});

describe("newUUIDv7", () => {
  test("正規の 36 文字で、版は 7、変種は RFC 9562(10xx)", () => {
    const u = newUUIDv7();
    expect(u).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(parseUUID(u)).toBe(u);
  });

  test("続けて採っても重ならない", () => {
    const now = new Date();
    const ids = new Set(Array.from({ length: 1000 }, () => newUUIDv7(now)));
    expect(ids.size).toBe(1000);
  });
});

describe("uuidV7Time", () => {
  test("採番の時刻をミリ秒まで取り出せる", () => {
    const at = new Date("2026-12-24T09:30:15.123Z");
    expect(uuidV7Time(newUUIDv7(at)).getTime()).toBe(at.getTime());
  });

  test("時刻を渡さなければ今の時刻で採る", () => {
    const before = Date.now();
    const got = uuidV7Time(newUUIDv7()).getTime();
    expect(got).toBeGreaterThanOrEqual(before);
    expect(got).toBeLessThanOrEqual(Date.now());
  });
});
