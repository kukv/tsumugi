import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fspath from "../../domain/fspath/fspath";
import { Commands, type Program, Programs } from "./launch";

let dir = "";
let live: Program[] = [];

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tsumugi-launch-")));
});

afterEach(async () => {
  await Promise.all(live.map((p) => p.stop()));
  live = [];
  rmSync(dir, { recursive: true, force: true });
});

async function start(js: string, grace = 5000): Promise<Program> {
  const p = await new Programs(grace).start([process.execPath, "-e", js], fspath.newAbs(dir));
  live.push(p);
  return p;
}

async function until(ok: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error("時間切れ");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("Programs", () => {
  test("作業場所で動かし、標準出力と標準エラーと終了コードを取る", async () => {
    const p = await start(`console.log(process.cwd()); console.error("だめ"); process.exitCode = 3`);
    await p.settle(4000);
    expect(p.exitCode()).toBe(3);
    expect(p.output()).toContain(dir);
    expect(p.output()).toContain("だめ");
  });

  test("出力は末尾だけを残す", async () => {
    const p = await start(`console.log("先頭" + "あ".repeat(20000) + "末尾")`);
    await p.settle(4000);
    await until(() => p.output().includes("末尾"));
    expect(Buffer.byteLength(p.output())).toBeLessThanOrEqual(8 << 10);
    expect(p.output()).not.toContain("先頭");
    expect(p.output()).not.toContain("\uFFFD");
  });

  test("止めると、子のプロセスも止まる", async () => {
    const child = `require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"])`;
    const p = await start(`console.log("pid=" + ${child}.pid + "."); setInterval(() => {}, 1000)`);
    await until(() => /pid=\d+\./.test(p.output()));
    const pid = Number(/pid=(\d+)/.exec(p.output())?.[1]);
    expect(p.exitCode()).toBeUndefined();
    await p.stop();
    expect(p.exitCode()).toBeDefined();
    await until(() => !alive(pid));
  });

  test.skipIf(process.platform === "win32")("SIGTERM を無視しても、猶予のあとで止める", async () => {
    const p = await start(`process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000)`, 200);
    await until(() => p.output().includes("ready"));
    await p.stop();
    expect(p.exitCode()).toBe(-1);
  });

  test("無いコマンドは投げる", async () => {
    const err = await new Programs().start(["tsumugi-no-such-command"], fspath.newAbs(dir)).catch((e: unknown) => e);
    expect((err as Error).message).toContain("executable file not found");
  });
});

describe("Commands", () => {
  const run = (js: string) => {
    const p = new Commands(200).start([process.execPath, "-e", js], fspath.newAbs(dir));
    live.push(p);
    return p;
  };

  test("入力を空にし、出力を読み切ってから、末尾だけを返す", async () => {
    const p = run(
      `process.stdin.on("end", () => console.log("先頭" + "あ".repeat(50000) + "末尾")); process.stdin.resume()`,
    );
    await p.drain();
    expect(p.exitCode()).toBe(0);
    expect(p.output().trimEnd().endsWith("末尾")).toBe(true);
    expect(p.output()).not.toContain("先頭");
    expect(Buffer.byteLength(p.output())).toBeLessThanOrEqual(32 << 10);
    expect(p.isCut()).toBe(true);
  });

  test("止めると、止める合図を無視する子のプロセスも止まる", async () => {
    const child = `process.on("SIGTERM", () => {}); console.log("pid=" + process.pid + "."); setInterval(() => {}, 1000)`;
    const p = run(
      `process.on("SIGTERM", () => {}); require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(child)}], { stdio: "inherit" }); setInterval(() => {}, 1000)`,
    );
    await until(() => /pid=\d+\./.test(p.output()));
    const pid = Number(/pid=(\d+)/.exec(p.output())?.[1]);
    await p.stop();
    await p.drain();
    await until(() => !alive(pid));
    expect(p.isCut()).toBe(false);
  });

  test("無いコマンドは投げる", () => {
    expect(() => new Commands().start(["tsumugi-no-such-command"], fspath.newAbs(dir))).toThrow(
      "executable file not found",
    );
  });
});
