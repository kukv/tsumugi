import { describe, expect, test } from "bun:test";
import { ValidationError } from "../errors";
import * as remote from "./remote";

const parse = (v: unknown) => remote.parseMessage(JSON.stringify(v));

describe("parseMessage", () => {
  test("5 種類を読み、知らない項目を落とす", () => {
    expect(parse({ type: "pair", version: 1, secret: "s", later: 1 })).toEqual({
      type: "pair",
      version: 1,
      secret: "s",
    });
    expect(parse({ type: "paired", later: 1 })).toEqual({ type: "paired" });
    expect(parse({ type: "hello", protocols: [1, 2], name: "pc", later: 1 })).toEqual({
      type: "hello",
      protocols: [1, 2],
      name: "pc",
      operations: [],
    });
    expect(parse({ type: "ping", later: 1 })).toEqual({ type: "ping" });
    expect(parse({ type: "revoked", later: 1 })).toEqual({ type: "revoked" });
  });

  test("知らない種類は unknown にする", () => {
    expect(parse({ type: "later" })).toBe("unknown");
  });

  test("JSON でない行と形の違う行を断り、文に中身を含めない", () => {
    const lines = [
      "{",
      "secret-text",
      "[]",
      "null",
      '"ping"',
      "{}",
      '{"type":1}',
      '{"type":"pair","version":"1","secret":"s"}',
      '{"type":"pair","version":1}',
      '{"type":"hello","protocols":"1"}',
      '{"type":"hello","protocols":["1"],"name":"pc"}',
      '{"type":"hello","protocols":[1]}',
    ];
    for (const line of lines) {
      let caught: unknown;
      try {
        remote.parseMessage(line);
      } catch (e) {
        caught = e;
      }
      expect({ line, ok: caught instanceof ValidationError }).toEqual({ line, ok: true });
      expect((caught as Error).message).toBe("入力が正しくありません: 受け取った通信の形が正しくありません");
      expect((caught as Error).cause).toBeUndefined();
    }
  });

  test("相手の名前は、制御文字を除いて 64 文字で切る", () => {
    const name = (raw: string) => parse({ type: "hello", protocols: [1], name: raw });
    expect(name("a\u001b\n\u007f\u009fb")).toMatchObject({ name: "ab" });
    expect(name(`\n${"😀".repeat(65)}`)).toMatchObject({ name: "😀".repeat(64) });
    expect(name("")).toMatchObject({ name: "名前の分からない PC" });
    expect(name("\r\n")).toMatchObject({ name: "名前の分からない PC" });
  });

  test("相手の名前は、見えない文字と前後の空白を除く", () => {
    const name = (raw: string) => parse({ type: "hello", protocols: [1], name: raw });
    // 向きを変える文字、幅の無い文字、行と段落の区切り、対になっていないサロゲート
    expect(name("a\u202e\u2066\u200b\u2028\u2029\ud800b\udc00")).toMatchObject({ name: "ab" });
    for (const raw of ["   ", "\u00a0", "\u3000\u200b "]) {
      expect(name(raw)).toMatchObject({ name: "名前の分からない PC" });
    }
    expect(name("\u00a0 my PC \u3000")).toMatchObject({ name: "my PC" });
    // 切ったあとの末尾に空白を残さない
    expect(name(`  ${"a".repeat(63)} b`)).toMatchObject({ name: "a".repeat(63) });
  });

  test("相手の名前は、表示されない文字だけなら名前が無いものにする", () => {
    const name = (raw: string) => parse({ type: "hello", protocols: [1], name: raw });
    // ハングルの埋め草、点字の空白、結合を止める文字
    for (const raw of ["\u3164", "\u2800\u2800", "\u115f\u1160\uffa0", "\u034f \u3164"]) {
      expect(name(raw)).toMatchObject({ name: "名前の分からない PC" });
    }
    expect(name("a\u3164b\u2800")).toMatchObject({ name: "ab" });
  });

  test("相手の名前の重ねる記号は、続けて 3 つまでにする", () => {
    const name = (raw: string) => parse({ type: "hello", protocols: [1], name: raw });
    const mark = "\u0301";
    expect(name(`a${mark.repeat(30)}b${mark.repeat(4)}`)).toMatchObject({
      name: `a${mark.repeat(3)}b${mark.repeat(3)}`,
    });
    // 見えない文字を挟んでも、続いているものとして数える
    expect(name(`a${mark.repeat(3)}\u034f${mark.repeat(3)}`)).toMatchObject({ name: `a${mark.repeat(3)}` });
  });

  // 「接続中」は一覧の行が足す語なので、名前に含まれていても書き換えない
  test("相手の名前に「接続中」があっても、そのまま持つ", () => {
    expect(parse({ type: "hello", protocols: [1], name: "pc 接続中" })).toMatchObject({ name: "pc 接続中" });
  });
});

describe("タスクと会話のやり取りの 1 通", () => {
  test("頼み、返事、断り、変わった、を読み、知らない項目を落とす", () => {
    expect(parse({ type: "request", id: 0, operation: "tasks", later: 1 })).toEqual({
      type: "request",
      id: 0,
      operation: "tasks",
    });
    expect(parse({ type: "response", id: 1, body: "[", last: false, later: 1 })).toEqual({
      type: "response",
      id: 1,
      body: "[",
      last: false,
    });
    expect(parse({ type: "refused", id: 2, reason: "busy", later: 1 })).toEqual({
      type: "refused",
      id: 2,
      reason: "busy",
    });
    expect(parse({ type: "changed", operation: "tasks", later: 1 })).toEqual({ type: "changed", operation: "tasks" });
  });

  test("知らない operation は通す(答える側が断る)", () => {
    expect(parse({ type: "request", id: 1, operation: "later" })).toMatchObject({ operation: "later" });
    expect(parse({ type: "changed", operation: "later" })).toMatchObject({ operation: "later" });
  });

  test("知らない reason は failed にする", () => {
    for (const reason of ["unsupported", "busy", "failed", "not_found", "denied", "unavailable", "uncertain"]) {
      expect(parse({ type: "refused", id: 1, reason })).toMatchObject({ reason });
    }
    expect(parse({ type: "refused", id: 1, reason: "later" })).toMatchObject({ reason: "failed" });
  });

  test("頼みと変わったは、エージェントを持てる", () => {
    const longest = "a".repeat(128);
    expect(parse({ type: "request", id: 1, operation: "timeline", agent: longest })).toMatchObject({ agent: longest });
    expect(parse({ type: "changed", operation: "timeline", agent: "a1" })).toMatchObject({ agent: "a1" });
    for (const agent of [1, null, "", `${longest}a`, "😀".repeat(65)]) {
      expect(() => parse({ type: "request", id: 1, operation: "timeline", agent })).toThrow(ValidationError);
      expect(() => parse({ type: "changed", operation: "timeline", agent })).toThrow(ValidationError);
    }
  });

  // 前の版の相手には、今までと同じ行を送る
  test("エージェントの無い頼みと変わったは、送る JSON に agent が出ない", () => {
    const request: remote.Message = { type: "request", id: 1, operation: "tasks", agent: undefined };
    const changed: remote.Message = { type: "changed", operation: "tasks", agent: undefined };
    expect(JSON.stringify(request)).toBe('{"type":"request","id":1,"operation":"tasks"}');
    expect(JSON.stringify(changed)).toBe('{"type":"changed","operation":"tasks"}');
    expect(parse(request)).toMatchObject({ agent: undefined });
  });

  test("形の違う行を断り、文にも cause にも中身を入れない", () => {
    const bad = [
      { type: "request", operation: "tasks" },
      { type: "request", id: "1", operation: "tasks" },
      { type: "request", id: -1, operation: "tasks" },
      { type: "request", id: 1.5, operation: "tasks" },
      { type: "request", id: 2 ** 53, operation: "tasks" },
      { type: "request", id: 1 },
      { type: "response", id: 1, body: 1, last: true },
      { type: "response", id: 1, body: "secret-text" },
      { type: "response", id: -1, body: "secret-text", last: true },
      { type: "refused", id: 1 },
      { type: "refused", reason: "busy" },
      { type: "changed" },
      { type: "changed", operation: 1 },
    ];
    for (const value of bad) {
      let caught: unknown;
      try {
        parse(value);
      } catch (e) {
        caught = e;
      }
      expect({ value, ok: caught instanceof ValidationError }).toEqual({ value, ok: true });
      expect((caught as Error).message).toBe("入力が正しくありません: 受け取った通信の形が正しくありません");
      expect((caught as Error).cause).toBeUndefined();
    }
  });
});

describe("hello の operations", () => {
  const operations = (value: unknown) => parse({ type: "hello", protocols: [1], name: "pc", operations: value });

  test("知っている値だけを、重ねずに残す", () => {
    expect(operations(["tasks", "later", 1, null, "tasks"])).toMatchObject({ operations: ["tasks"] });
    // この版が相手に許していない操作も、相手が出すなら残す
    expect(operations(["timeline", "tasks"])).toMatchObject({ operations: ["tasks", "timeline"] });
    expect(operations(["later"])).toMatchObject({ operations: [] });
    expect(operations(["send"])).toMatchObject({ operations: ["send"] });
  });

  // 前の版の相手は operations を送らない
  test("無いか配列でなければ 0 件にし、断らない", () => {
    for (const value of [undefined, null, "tasks", 1, { tasks: true }]) {
      expect(operations(value)).toMatchObject({ operations: [] });
    }
  });

  test("一番長い名前を付けても、hello は 1 KiB に収まる", () => {
    const line = JSON.stringify({
      type: "hello",
      protocols: remote.protocols,
      name: "あ".repeat(255),
      operations: ["tasks", "timeline"] satisfies remote.Operation[],
    });
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(1024);
  });
});

describe("相手に 1 通送る", () => {
  const request = { type: "request", id: 1, operation: "send", agent: "a1" };

  test("頼みは、文と送信の ID を持てる。長さと空は、ここでは断らない", () => {
    for (const [text, sendId] of [
      ["やあ", "s1"],
      ["", ""],
      ["a".repeat(remote.maxSendLength + 1), "s".repeat(65)],
    ]) {
      expect(parse({ ...request, text, sendId })).toMatchObject({ text, sendId });
    }
    expect(parse(request)).toMatchObject({ text: undefined, sendId: undefined });
  });

  test("文と送信の ID が文字列でなければ、形の違う行にする", () => {
    for (const value of [1, null, true, ["x"], { x: 1 }]) {
      expect(() => parse({ ...request, text: value })).toThrow(ValidationError);
      expect(() => parse({ ...request, sendId: value })).toThrow(ValidationError);
    }
  });

  // 許すのは画面と切り替えを入れる版から
  test("この版は、相手に send を許さず、頼みもしない", () => {
    expect(remote.operations).toEqual(["tasks", "timeline"]);
  });

  test.each([
    ["1 文字", "a", "s"],
    ["10,000 文字", "a".repeat(10_000), "s".repeat(64)],
    ["絵文字 10,000 文字", "😀".repeat(10_000), "😀".repeat(64)],
    ["前後に空白のある文", "\n a \u3000", "s"],
    ["絵文字だけの文", "❤\ufe0f👩\u200d💻👍\u{1f3fd}", "s"],
    ["国旗だけの文", "🇯🇵", "s"],
    ["キーキャップだけの文", "1\ufe0f\u20e3", "s"],
    ["アラビア文字だけの文", "مرحبا", "s"],
    ["デーヴァナーガリーだけの文", "नमस्ते", "s"],
    ["タイ文字だけの文", "สวัสดี", "s"],
    ["記号だけの文", "?!…→★", "s"],
  ])("%s は送れる", (_, text, sendId) => {
    expect(remote.isSend(text, sendId)).toBe(true);
    expect(() => remote.checkSend(text, sendId)).not.toThrow();
  });

  const badText = "入力が正しくありません: 文は 1〜10,000 文字で入力してください";
  const badID = "入力が正しくありません: 送信の ID が正しくありません";

  test.each<[string, string | undefined, string | undefined, string]>([
    ["文が無い", undefined, "s", badText],
    ["空の文", "", "s", badText],
    ["空白だけの文", " \t\r\n\u3000\u00a0", "s", badText],
    ["見えない文字だけの文", "\u200b\u3164\u2800\ufff9\u0007", "s", badText],
    ["表示を助ける文字だけの文", "\u200c\u200d\ufe0f \n", "s", badText],
    ["片割れの文字だけの文", "\ud83d \ude00", "s", badText],
    ["10,001 文字", "a".repeat(10_001), "s", badText],
    ["絵文字 10,001 文字", "😀".repeat(10_001), "s", badText],
    ["ID が無い", "a", undefined, badID],
    ["空の ID", "a", "", badID],
    ["65 文字の ID", "a", "s".repeat(65), badID],
  ])("%sは送れない", (_, text, sendId, message) => {
    expect(remote.isSend(text, sendId)).toBe(false);
    if (text === undefined || sendId === undefined) return;
    expect(() => remote.checkSend(text, sendId)).toThrow(ValidationError);
    expect(() => remote.checkSend(text, sendId)).toThrow(message);
  });
});

test("negotiate は共通で一番大きい番号を選び、無ければ更新する側を示す", () => {
  expect(remote.negotiate([1, 2, 3], [2, 3, 4])).toEqual({ kind: "ok", protocol: 3 });
  expect(remote.negotiate([1], [1])).toEqual({ kind: "ok", protocol: 1 });
  expect(remote.negotiate([1], [2, 3])).toEqual({ kind: "update", who: "self" });
  expect(remote.negotiate([3, 4], [1, 2])).toEqual({ kind: "update", who: "peer" });
  expect(remote.negotiate([1], [])).toEqual({ kind: "update", who: "peer" });
});

describe("checkAgentID", () => {
  test.each(["a", "UUID でなくてよい", "a".repeat(128), "😀".repeat(64)])("%p は通る", (id) => {
    expect(() => remote.checkAgentID(id)).not.toThrow();
  });

  test.each(["", "a".repeat(129), "😀".repeat(65)])("%p は断る", (id) => {
    expect(() => remote.checkAgentID(id)).toThrow(ValidationError);
    expect(() => remote.checkAgentID(id)).toThrow("入力が正しくありません: エージェントの ID が正しくありません");
  });
});
