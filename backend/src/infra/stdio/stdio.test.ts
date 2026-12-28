import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import path from "node:path";
import { PassThrough } from "node:stream";
import { spawnGroup } from "../proc/proc";
import { maxMessage, StreamChannel } from "./stdio";

let error: Mock<typeof console.error>;
beforeEach(() => {
  error = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  error.mockRestore();
});

function setup() {
  const input = new PassThrough();
  const output = new PassThrough();
  const ch = new StreamChannel(input, output);
  return { input, output, ch };
}

// たまっているものを全部読む(read は 1 回で全部を返すとは限らない)。
function read(s: PassThrough): Buffer {
  const out: Buffer[] = [];
  for (let b = s.read() as Buffer | null; b !== null; b = s.read() as Buffer | null) out.push(b);
  return Buffer.concat(out);
}

// texts を send したときに流れるバイト列。
function wire(...texts: string[]): Buffer {
  const { output, ch } = setup();
  for (const t of texts) ch.send(t);
  return read(output);
}

const tick = () => new Promise((r) => setImmediate(r));

describe("StreamChannel", () => {
  test("1 バイトずつ届いても、まとまって届いても、送った単位に戻る", async () => {
    const texts = ["", "あ🙂", '{"a":1}\n', "\uFEFFbom"];
    const bytes = wire(...texts);
    for (const chunks of [[bytes], [...bytes].map((b) => Buffer.from([b]))]) {
      const { input, ch } = setup();
      const got: string[] = [];
      ch.onMessage((t) => got.push(t));
      for (const c of chunks) input.write(c);
      await tick();
      expect(got).toEqual(texts);
    }
  });

  test("結ぶ前に届いたものと閉じたことは、結んだときに渡す。閉じたことは 1 回だけ", async () => {
    const { input, ch } = setup();
    input.end(wire("a", "b"));
    await tick();
    const got: string[] = [];
    ch.onMessage((t) => got.push(t));
    ch.onClose(() => got.push("閉じた"));
    ch.close();
    expect(got).toEqual(["a", "b", "閉じた"]);
    expect(error).not.toHaveBeenCalled();
  });

  test("閉じたあとの send は捨て、書く側を閉じる", async () => {
    const { output, ch } = setup();
    let closed = 0;
    ch.onClose(() => closed++);
    ch.send("a");
    ch.close();
    ch.close();
    ch.send("b");
    expect(closed).toBe(1);
    expect(read(output)).toEqual(wire("a"));
    expect(output.writableEnded).toBe(true);
  });

  test("受け手が投げても、次のものを渡す", async () => {
    const { input, ch } = setup();
    const got: string[] = [];
    ch.onMessage((t) => {
      got.push(t);
      throw new Error("受け手の失敗");
    });
    input.write(wire("a", "b"));
    await tick();
    expect(got).toEqual(["a", "b"]);
  });

  const header = (size: number) => {
    const b = Buffer.from("TSMG\0\0\0\0");
    b.writeUInt32BE(size, 4);
    return b;
  };
  test.each([
    ["通信でないもの", Buffer.from("warning: something\n"), "標準入出力に、通信でないものが混ざりました"],
    ["上限を超えた 1 通", header(maxMessage + 1), "届いた 1 通が大きすぎます"],
    ["UTF-8 でない本文", Buffer.concat([header(1), Buffer.from([0xff])]), "届いた 1 通を読めません"],
    ["途中で終わった 1 通", wire("abc").subarray(0, 9), "標準入出力の通信が途中で終わりました"],
  ])("%s が届いたら、ログに残して閉じる", async (_, bytes, message) => {
    const { input, ch } = setup();
    let closed = 0;
    ch.onMessage(() => {
      throw new Error("渡さない");
    });
    ch.onClose(() => closed++);
    input.end(bytes);
    await tick();
    expect(closed).toBe(1);
    expect(error.mock.calls.map((c) => c[0] as string)).toEqual([message]);
  });

  test("上限を超えた 1 通は、送らずに閉じる", () => {
    const { output, ch } = setup();
    let closed = 0;
    ch.onClose(() => closed++);
    ch.send("a".repeat(maxMessage + 1));
    expect(closed).toBe(1);
    expect(read(output)).toHaveLength(0);
  });
});

// 画面なしの側は、ふだんはこのテストの実行環境(bun)で動かす。CI の Linux では、1 つにまとめた実行ファイルでも確かめる。
const bin = process.env["TSUMUGI_HEADLESS_BIN"] ?? "";
const command = bin === "" ? [process.execPath, path.join(import.meta.dir, "testdata", "echo.ts")] : [bin];

describe("openStdio", () => {
  test("別のプロセスと、上限に近い 1 通を往復できる。入力を閉じると終わる", async () => {
    const [cmd = "", ...args] = command;
    const p = spawnGroup(cmd, args, { env: process.env });
    let stderr = "";
    p.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    const exited = new Promise<number | null>((r) => p.on("exit", r));
    try {
      let ch: StreamChannel | undefined;
      await new Promise<void>((onReady) => (ch = new StreamChannel(p.stdout, p.stdin, { onReady })));
      if (ch === undefined) throw new Error("通信路が無い");
      const got: string[] = [];
      let arrived = () => {};
      ch.onMessage((t) => {
        got.push(t);
        arrived();
      });
      // 添付 1 つ(20 MB)を base64 にした大きさと、上限ちょうど
      const sent = ["あ", "x".repeat(27 * 1024 * 1024), "y".repeat(maxMessage - 3) + "あ", "終わり"];
      const all = new Promise<void>((r) => (arrived = () => got.length === sent.length && r()));
      for (const t of sent) ch.send(t);
      await all;
      // 大きな文字列を失敗の出力に出さないよう、同じかだけを比べる
      expect(got.map((t, i) => t === sent[i])).toEqual([true, true, true, true]);
      ch.close();
      expect(await exited).toBe(0);
      // 画面なしの側が標準出力に書いたものは、標準エラーに出る
      expect(stderr).toContain("ログ ClaudeAdapter");
      expect(stderr).toContain("標準出力への直の書き込み");
      expect(stderr).toContain("閉じた");
    } finally {
      p.kill("SIGKILL");
    }
  }, 30_000);
});
