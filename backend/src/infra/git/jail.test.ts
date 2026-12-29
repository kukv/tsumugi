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
  if (process.platform !== "darwin" || !jail.supported()) return false;
  try {
    const r = await procRun("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]);
    return r.code === 0;
  } catch {
    return false;
  }
}
const onMac = await jailWorks();

// bubblewrap の実機テストは Linux の CI でだけ流す。手元(サンドボックスの中)では入れ子で落ちるので skip される。
async function bwrapWorks(): Promise<boolean> {
  if (process.platform !== "linux" || !jail.supported()) return false;
  try {
    const tmp = process.env["TMPDIR"] ?? "/tmp";
    const [file = "", ...prefix] = jail.wrap({ writable: [tmp], denied: [] });
    const r = await procRun(file, [...prefix, "true"]);
    return r.code === 0;
  } catch {
    return false;
  }
}
const onLinux = await bwrapWorks();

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

describe.skipIf(!onLinux)("TestJailBlocksWritesLinux", () => {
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

  test("/dev/null には書ける(包んだ git や ssh が動く)", async () => {
    const w = tempDir();
    const [file = "", ...prefix] = jail.wrap({ writable: [w], denied: [] });
    const r = await procRun(file, [...prefix, "/bin/sh", "-c", "printf x > /dev/null"]);
    expect(r.code).toBe(0);
  });

  test("本物の /dev/shm には書けない(--dev で作り直すので bind されない)", async () => {
    const w = tempDir();
    const target = path.join("/dev/shm", `tsumugi-jail-${process.pid}-${Date.now()}`);
    // 包みの中では使い捨ての /dev/shm に書けてしまう(成功しうる)が、それは jail の中だけ。
    // 本物(ホスト)の /dev/shm には現れないことが守りの本質。--dev-bind なら現れてしまう。
    await writeUnder({ writable: [w], denied: [] }, target);
    expect(existsSync(target)).toBe(false);
  });

  test("外のプロセスは /proc から見えない(pid の名前空間を分ける)", async () => {
    const w = tempDir();
    const [file = "", ...prefix] = jail.wrap({ writable: [w], denied: [] });
    // 外のプロセス(テストランナー)の pid が、分けた名前空間の /proc に無ければ、/proc/<外>/root 越しの外書きも塞がる
    const r = await procRun(file, [
      ...prefix,
      "/bin/sh",
      "-c",
      `test -e /proc/${process.pid} && echo FOUND || echo GONE`,
    ]);
    expect(r.stdout.trim()).toBe("GONE");
  });

  test("取り消すと、包んだ中のプロセスも残らない", async () => {
    const w = tempDir();
    const marker = path.join(w, "survived");
    const ac = new AbortController();
    const [file = "", ...prefix] = jail.wrap({ writable: [w], denied: [] });
    // 中で sleep したあとに marker を書く。取り消しで中まで止まれば、marker は書かれない。
    const p = procRun(file, [...prefix, "/bin/sh", "-c", `sleep 3; printf x > ${marker}`], { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 500)); // 中の sleep が走り出すのを待つ
    ac.abort();
    await p.catch(() => {}); // 取り消しで reject する
    await new Promise((r) => setTimeout(r, 3500)); // sleep が終わっていたはずの時間を過ぎるまで待つ
    expect(existsSync(marker)).toBe(false); // bwrap を止めると名前空間ごと巻き取られ、中の sleep は marker を書けない
  });
});

// Jailer のロジックは実機の包みなしに確かめる。exec を差し替え、流したコマンドを記録する。
// supported() が真の環境(包む道具がある)でだけ流す。probe は supported() が偽だと exec を呼ばないため。
describe.skipIf(!jail.supported())("TestJailer", () => {
  type Call = { cmd: string; args: readonly string[] };
  function fakeExec(code: number): { exec: typeof procRun; calls: Call[] } {
    const calls: Call[] = [];
    const exec = ((cmd: string, args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
      calls.push({ cmd, args });
      return Promise.resolve({ code, stdout: "", stderr: "" });
    }) as typeof procRun;
    return { exec, calls };
  }
  const j: jail.Jail = { writable: ["/w"], denied: [] };

  test("works は初回だけ試して結果を覚える", async () => {
    const { exec, calls } = fakeExec(0);
    const jr = new jail.Jailer(exec);
    expect(await jr.works()).toBe(true);
    expect(await jr.works()).toBe(true);
    expect(await jr.works()).toBe(true);
    expect(calls.length).toBe(1);
  });

  test("包めるときは wrap で前置きして流す", async () => {
    const { exec, calls } = fakeExec(0);
    const jr = new jail.Jailer(exec);
    await jr.run(j, "git", ["status"]);
    expect(calls.length).toBe(2); // probe と本番
    const real = calls[1];
    const [wrapFile] = jail.wrap(j);
    expect(real.cmd).toBe(wrapFile);
    expect(real.args).toContain("git");
    expect(real.args).toContain("status");
  });

  test("包めないときは包まずにそのまま流す", async () => {
    const { exec, calls } = fakeExec(1); // probe が失敗する
    const jr = new jail.Jailer(exec);
    await jr.run(j, "git", ["status"]);
    expect(calls.length).toBe(2);
    expect(calls[1]).toEqual({ cmd: "git", args: ["status"] });
  });
});
