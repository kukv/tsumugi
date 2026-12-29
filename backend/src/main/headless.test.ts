// 画面なしの入口を子プロセスとして動かす。ホームは一時ディレクトリ、claude は偽物にする。
// TSUMUGI_HEADLESS_BIN があれば、まとめた実行ファイルを動かす(CI の Linux)。
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pkg from "../../package.json";
import type { Clock } from "../app/remote/deps";
import { Mailbox } from "../app/remote/mailbox";
import { type Message, plainCodec, Wire } from "../app/remote/wire";
import { type GroupProcess, spawnGroup } from "../infra/proc/proc";
import { StreamChannel } from "../infra/stdio/stdio";

const bin = process.env["TSUMUGI_HEADLESS_BIN"] ?? "";
const command = bin === "" ? [process.execPath, path.join(import.meta.dir, "headless.ts")] : [bin];
const clock: Clock = {
  now: () => new Date(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

// Windows の版は無い。偽の claude もシェルの台本なので動かない
describe.skipIf(process.platform === "win32")("画面なしの入口", () => {
  let home: string;
  let pids: string;
  const procs: GroupProcess[] = [];

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "tsumugi-headless-"));
    pids = path.join(home, "pids");
    mkdirSync(path.join(home, "bin"));
    const claude = path.join(home, "bin", "claude");
    // 入力が閉じても終わらない claude
    writeFileSync(
      claude,
      `#!/bin/sh\n[ "$1" = --version ] && { echo "2.1.358 (Claude Code)"; exit 0; }\necho $$ >> '${pids}'\nwhile :; do sleep 0.1; done\n`,
    );
    chmodSync(claude, 0o755);
  });
  afterEach(() => {
    for (const p of procs.splice(0)) p.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true });
  });

  function start(...args: string[]) {
    return launch([...command, ...args]);
  }

  function launch([cmd = "", ...rest]: string[]) {
    // SHELL を動かないものにして、利用者のログインシェルの設定を読ませない(PATH も偽の claude のまま残る)
    const env = { HOME: home, PATH: `${home}/bin:/usr/bin:/bin`, SHELL: "/usr/bin/false" };
    const p = spawnGroup(cmd, rest, { env });
    procs.push(p);
    let stderr = "";
    p.stderr.on("data", (b: Buffer) => {
      stderr += b.toString();
    });
    const exited = new Promise<number | null>((r) => p.on("exit", r));
    return { p, exited, stderr: () => stderr };
  }

  async function connect(...args: string[]) {
    return ready(start(...args));
  }

  async function ready(started: ReturnType<typeof launch>) {
    let ch: StreamChannel | undefined;
    await new Promise<void>((resolve, reject) => {
      ch = new StreamChannel(started.p.stdout, started.p.stdin, { onReady: resolve });
      void started.exited.then((code) => reject(new Error(`${code} ${started.stderr()}`)));
    });
    return { ...started, ch: ch as StreamChannel };
  }

  const secret = () => path.join(home, "windows", "dev.kukv.tsumugi", "remote");
  const until = async (ok: () => boolean) => {
    while (!ok()) await Bun.sleep(20);
  };
  const running = () =>
    existsSync(pids)
      ? readFileSync(pids, "utf8")
          .split("\n")
          .filter((pid) => {
            try {
              return pid !== "" && process.kill(Number(pid), 0);
            } catch {
              return false;
            }
          })
      : [];

  test("つないで tree を読み、入力を閉じると、claude を残さずに終わる", async () => {
    const { ch, exited } = await connect(secret());
    const wire = new Wire(new Mailbox(ch), plainCodec, clock);
    expect((await wire.greet({ version: pkg.version, boot: "b" }))?.version).toBe(pkg.version);
    const reply = new Promise<Message>((r) => wire.listen((m) => m.t === "res" && r(m)));
    wire.send({ t: "req", id: "1", method: "tree", params: undefined });
    expect(await reply).toEqual({ t: "res", id: "1", result: { ok: true, value: [] } });
    await until(() => running().length > 0);
    wire.close();
    expect(await exited).toBe(0);
    expect(running()).toEqual([]);
    expect(existsSync(secret())).toBe(false);
  }, 20_000);

  test("組み立てのあいだに入力が閉じても終わる", async () => {
    const { p, exited } = start(secret());
    p.stdin.end();
    expect(await exited).toBe(0);
    expect(running()).toEqual([]);
  }, 20_000);

  test("SIGTERM で片づけて終わる", async () => {
    const { p, exited } = await connect(secret());
    await until(() => running().length > 0);
    process.kill(p.pid as number, "SIGTERM");
    expect(await exited).toBe(0);
    expect(running()).toEqual([]);
  }, 20_000);

  // まとめた実行ファイルには、失敗を起こす台本を足せない
  test.skipIf(bin !== "")(
    "受け手のない Promise の失敗でも、片づけてから 1 で終わる",
    async () => {
      const preload = path.join(home, "reject.ts");
      const go = path.join(home, "go");
      writeFileSync(
        preload,
        `import { existsSync } from "node:fs";
const timer = setInterval(() => {
  if (!existsSync(${JSON.stringify(go)})) return;
  clearInterval(timer);
  void Promise.reject(new Error("受け手がない"));
}, 20);
`,
      );
      const { exited, stderr } = await ready(
        launch([process.execPath, "--preload", preload, path.join(import.meta.dir, "headless.ts"), secret()]),
      );
      await until(() => running().length > 0);
      writeFileSync(go, "");
      expect(await exited).toBe(1);
      expect(stderr()).toContain("受け手がない");
      expect(running()).toEqual([]);
    },
    20_000,
  );

  test("前に起動したものが終わるまで、次は始めない", async () => {
    const first = await connect(secret());
    const second = start(secret());
    let ready = false;
    const ch = new StreamChannel(second.p.stdout, second.p.stdin, { onReady: () => (ready = true) });
    await Bun.sleep(1000);
    expect(ready).toBe(false);
    first.ch.close();
    await first.exited;
    await until(() => ready);
    ch.close();
    expect(await second.exited).toBe(0);
  }, 30_000);

  test.each([[[]], [["remote"]]])("読ませない場所を絶対パスで渡さなければ(%j)、起動しない", async (args) => {
    const { exited, stderr } = start(...args);
    expect(await exited).toBe(1);
    expect(stderr()).toContain("読ませない場所を、絶対パスで渡してください");
  });
});
