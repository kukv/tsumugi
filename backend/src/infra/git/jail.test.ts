import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { run as procRun } from "../proc/proc";
import * as jail from "./jail";

// sandbox-exec はサンドボックスの入れ子を許さないので、包みの実機テストは macOS の CI でだけ流す。
// 手元(サンドボックスの中)では、何もしない包みを試して落ちるので skip される。
async function jailWorks(): Promise<boolean> {
  if (process.platform !== "darwin" || !jail.available()) return false;
  try {
    const r = await procRun("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]);
    return r.code === 0;
  } catch {
    return false;
  }
}
const onMac = await jailWorks();

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = realpathSync(mkdtempSync(path.join(tmpdir(), "tsumugi-jail-")));
  temps.push(d);
  return d;
}

// writeUnder は、包みの中で target にファイルを書こうとし、終了コードと、実体に書けたかを返す。
async function writeUnder(j: jail.Jail, target: string): Promise<{ code: number; wrote: boolean }> {
  const [file = "", ...prefix] = jail.wrap(j);
  const r = await procRun(file, [...prefix, "/bin/sh", "-c", `printf x > ${target}`]);
  return { code: r.code, wrote: existsSync(target) };
}

describe.skipIf(process.platform !== "darwin")("TestMacProfile", () => {
  test("全部断ってから writable を開け、最後に denied をもう一度断る", () => {
    const [cmd, flag, profile] = jail.wrap({ writable: ["/w/a"], denied: ["/w/a/.git/hooks"] });
    expect([cmd, flag]).toEqual(["sandbox-exec", "-p"]);
    const p = profile ?? "";
    expect(p).toContain("(allow default)");
    // deny file-write* → allow writable → deny denied、の順(あとの規則が勝つ)
    expect(p.indexOf("(deny file-write*)")).toBeLessThan(p.indexOf('(subpath "/w/a")'));
    expect(p.indexOf('(subpath "/w/a")')).toBeLessThan(p.indexOf('(subpath "/w/a/.git/hooks")'));
  });
});

describe.skipIf(!onMac)("TestJailBlocksWritesMac", () => {
  test("writable の下には書ける", async () => {
    const w = tempDir();
    const r = await writeUnder({ writable: [w], denied: [] }, path.join(w, "ok"));
    expect(r.code).toBe(0);
    expect(r.wrote).toBe(true);
  });

  test("writable の外には書けない", async () => {
    const w = tempDir();
    const outside = tempDir();
    const r = await writeUnder({ writable: [w], denied: [] }, path.join(outside, "bad"));
    expect(r.code).not.toBe(0);
    expect(r.wrote).toBe(false);
  });

  test("外向きのリンクは、解いた先で止まる", async () => {
    const w = tempDir();
    const outside = tempDir();
    const target = path.join(outside, "target");
    symlinkSync(target, path.join(w, "link"));
    const r = await writeUnder({ writable: [w], denied: [] }, path.join(w, "link"));
    expect(r.code).not.toBe(0);
    expect(existsSync(target)).toBe(false);
  });

  test(".git の中で denied へ向けたリンクも止まる", async () => {
    const common = tempDir();
    const hooks = path.join(common, "hooks");
    const logs = path.join(common, "logs");
    mkdirSync(hooks);
    mkdirSync(logs);
    // logs の下から hooks へ向けたリンク(フックに行を足す手)
    symlinkSync(path.join(hooks, "evil"), path.join(logs, "evil"));
    const j = { writable: [common], denied: [hooks] };
    const r = await writeUnder(j, path.join(logs, "evil"));
    expect(r.code).not.toBe(0);
    expect(existsSync(path.join(hooks, "evil"))).toBe(false);
    // ふつうの logs への書き込みは通る
    const ok = await writeUnder(j, path.join(logs, "HEAD"));
    expect(ok.code).toBe(0);
    expect(ok.wrote).toBe(true);
  });

  test("読み取り・通信・Unix ソケットは包みの中でも使える", async () => {
    const w = tempDir();
    const sock = path.join(w, "s.sock");
    const server: Server = createServer((c) => c.end());
    await new Promise<void>((resolve) => server.listen(sock, resolve));
    try {
      const js = `require("net").connect(${JSON.stringify(sock)}).on("connect",()=>process.exit(0)).on("error",()=>process.exit(3))`;
      const [file = "", ...prefix] = jail.wrap({ writable: [w], denied: [] });
      // 外の読み取りも要るので、包みの中から bun を起こしてソケットに繋ぐ
      const r = await procRun(file, [...prefix, process.execPath, "-e", js]);
      expect(r.code).toBe(0);
    } finally {
      server.close();
    }
  });
});
