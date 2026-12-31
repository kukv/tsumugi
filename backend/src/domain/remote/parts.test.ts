import { describe, expect, test } from "bun:test";
import { ConflictError } from "../errors";
import * as remote from "./remote";

const join = (parts: readonly string[]) => {
  const all = new remote.Parts();
  for (const p of parts) all.add(p);
  return all.text();
};

describe("split と Parts", () => {
  // body は JSON の文字列なので、中身は JSON にした形でも確かめる(制御文字は \uXXXX になる)
  const kinds = {
    日本語: "あ".repeat(50_000),
    絵文字: "😀".repeat(30_000),
    分け目をまたぐサロゲート: `a${"😀".repeat(30_000)}`,
    制御文字: "\u0000\u0001\u001f\u007f\n\t".repeat(8000),
    "U+2028": "\u2028\u2029".repeat(20_000),
    引用符と逆斜線: '"\\'.repeat(30_000),
    対になっていないサロゲート: "\ud800".repeat(30_000),
  };

  test.each(Object.entries(kinds))("%s は、分けてつなぐと元に戻る", (_, text) => {
    expect(join(remote.split(text))).toBe(text);
    expect(join(remote.split(JSON.stringify(text)))).toBe(JSON.stringify(text));
  });

  test.each(Object.entries(kinds))("%s の JSON は、分けたどれを response にしても 64 KiB に収まる", (_, text) => {
    for (const body of remote.split(JSON.stringify(text))) {
      const line = JSON.stringify({ type: "response", id: Number.MAX_SAFE_INTEGER, body, last: false });
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(65_536);
      // 届いた先で読み直しても変わらない
      expect(remote.parseMessage(line)).toMatchObject({ body });
    }
  });

  test("partLength ずつに分け、空の文字列でも 1 つ返す", () => {
    expect(remote.split("")).toEqual([""]);
    expect(remote.split("a".repeat(remote.partLength))).toHaveLength(1);
    expect(remote.split("a".repeat(remote.partLength + 1)).map((p) => p.length)).toEqual([remote.partLength, 1]);
  });

  test("80 万字ちょうどは通り、返事は 40 通になる", () => {
    const text = "a".repeat(remote.maxBodyLength);
    expect(remote.split(text)).toHaveLength(40);
    expect(join(remote.split(text))).toBe(text);
  });

  test("80 万字を 1 字でも超えたら ConflictError にする", () => {
    const all = new remote.Parts();
    all.add("a".repeat(remote.maxBodyLength));
    expect(() => all.add("b")).toThrow(ConflictError);
    expect(() => all.add("b")).toThrow(/^いまの状態ではできません: 相手の PC からの返事が大きすぎます$/);
  });

  test("空の返事でも 40 通までで、41 通目は ConflictError にする", () => {
    const all = new remote.Parts();
    for (let i = 0; i < 40; i++) all.add("");
    expect(() => all.add("")).toThrow(ConflictError);
    expect(() => all.add("")).toThrow(/^いまの状態ではできません: 相手の PC からの返事が大きすぎます$/);
  });
});
