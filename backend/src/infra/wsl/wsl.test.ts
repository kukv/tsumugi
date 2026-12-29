// wsl.exe の代わりに、このテストの実行環境(bun)で偽の子プロセスを起動する。
import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type GroupProcess, type RunOptions, type RunResult, run, spawnGroup } from "../proc/proc";
import { decodeWsl, headlessCommand, listDistros, parseDistros, WslDialer } from "./wsl";

let warn: Mock<typeof console.warn>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
const procs: GroupProcess[] = [];
afterEach(() => {
  warn.mockRestore();
  for (const p of procs.splice(0)) p.kill("SIGKILL");
});

const verbose = [
  "  NAME                   STATE           VERSION",
  "* Ubuntu                 Running         2",
  "  Debian-12              Stopped         2",
  "  legacy                 Stopped         1",
  "  docker-desktop         Running         2",
  "  docker-desktop-data    Stopped         2",
  "",
].join("\r\n");

describe("listDistros", () => {
  const fakeRun = (stdout: Buffer, code = 0) => {
    const calls: { cmd: string; args: readonly string[]; opts?: RunOptions }[] = [];
    const fn = async (cmd: string, args: readonly string[], opts?: RunOptions): Promise<RunResult> => {
      calls.push({ cmd, args, opts });
      return { code, stdout: opts?.decode?.(stdout) ?? "", stderr: "" };
    };
    return { fn, calls };
  };

  test.each([
    ["UTF-8", Buffer.from(verbose)],
    ["UTF-16LE", Buffer.from(verbose, "utf16le")],
    ["BOM の付いた UTF-16LE", Buffer.from(`\uFEFF${verbose}`, "utf16le")],
  ])("%s の一覧から、WSL 2 のものだけを返す", async (_, out) => {
    const { fn, calls } = fakeRun(out);
    expect(await listDistros(undefined, fn)).toEqual(["Ubuntu", "Debian-12"]);
    expect(calls[0]?.cmd).toBe("wsl.exe");
    expect(calls[0]?.args).toEqual(["--list", "--verbose"]);
    expect(calls[0]?.opts?.env).toEqual({ WSL_UTF8: "1" });
  });

  test("見出しと状態がほかの言語でも読める", () => {
    expect(
      parseDistros("  名前      状態        バージョン\n* Ubuntu    実行中      2\n  a         停止 済み   2\n"),
    ).toEqual(["Ubuntu", "a"]);
  });

  test("1 つも無い(0 でない終了コード)か、wsl.exe を起動できなければ空", async () => {
    expect(await listDistros(undefined, fakeRun(Buffer.from("ありません", "utf16le"), 1).fn)).toEqual([]);
    expect(await listDistros(undefined, () => Promise.reject(new Error("無い")))).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  test("取り消しは signal.reason で投げる", async () => {
    const reason = new Error("取り消し");
    const list = listDistros(AbortSignal.abort(reason), () => Promise.reject(new Error("止まった")));
    await expect(list).rejects.toBe(reason);
  });

  test("ASCII だけの UTF-8 を UTF-16LE と読み違えない", () => {
    expect(decodeWsl(Buffer.from("Ubuntu"))).toBe("Ubuntu");
  });
});

describe("headlessCommand", () => {
  test("パスの区切りを / にし、中のシェルに引数で渡す", () => {
    const command = headlessCommand(String.raw`C:\Program Files\a b\t`, String.raw`C:\u\remote`, "x");
    expect(command.slice(3)).toEqual(["tsumugi", "C:/Program Files/a b/t", "C:/u/remote", "x"]);
    expect(command[2]).not.toContain('"');
  });

  // 偽の wslpath は、C: を外したパスを返す。bad だけは直せない
  describe.skipIf(process.platform === "win32")("中のシェル", () => {
    let dir = "";
    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), "wsl-command-"));
      const script = (name: string, body: string) => {
        writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`);
        chmodSync(path.join(dir, name), 0o755);
      };
      script("wslpath", '[ "$2" = C:/bad ] && exit 1; printf "%s\\n" "${2#C:}"');
      script("a b * $x", 'printf "[%s]" "$@"');
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));
    const start = (secret: string) => {
      const [cmd = "", ...args] = headlessCommand(`C:${dir}/a b * $x`, secret, "c d", "*");
      return run(cmd, args, { env: { PATH: `${dir}:${process.env["PATH"] ?? ""}` } });
    };

    test("空白や記号のあるパスも、1 つの引数のまま渡る", async () => {
      expect((await start("C:/鍵 の/$HOME/*")).stdout).toBe("[/鍵 の/$HOME/*][c d][*]");
    });

    test("鍵の置き場所を直せなければ、起動しない", async () => {
      const r = await start("C:/bad");
      expect(r.code).not.toBe(0);
      expect(r.stdout).toBe("");
    });
  });
});

describe("WslDialer", () => {
  const echo = path.join(import.meta.dir, "..", "stdio", "testdata", "echo.ts");

  // args(bun の引数)で偽の wsl.exe を起動する。渡された起動の指定を calls に残す。
  function dialer(args: readonly string[], opts: { readyTimeoutMs?: number; stopTimeoutMs?: number } = {}) {
    const calls: { cmd: string; args: readonly string[]; utf8: string | undefined }[] = [];
    const d = new WslDialer({
      distro: "Ubuntu",
      command: ["/opt/tsumugi/headless", "--a b"],
      spawn: (cmd, given, o) => {
        calls.push({ cmd, args: given, utf8: o.env["WSL_UTF8"] });
        const p = spawnGroup(process.execPath, args, o);
        procs.push(p);
        return p;
      },
      ...opts,
    });
    return { d, calls };
  }
  const exited = (p: GroupProcess | undefined) =>
    new Promise<number | null>((r) => {
      if (p === undefined || p.exitCode !== null) r(p?.exitCode ?? null);
      else p.on("exit", r);
    });

  test("シェルを通さずに起動してつなぎ、閉じると相手が終わる", async () => {
    const { d, calls } = dialer([echo]);
    const ch = await d.dial();
    expect(calls).toEqual([
      {
        cmd: "wsl.exe",
        args: ["-d", "Ubuntu", "--cd", "~", "--exec", "/opt/tsumugi/headless", "--a b"],
        utf8: "1",
      },
    ]);
    const got = new Promise<string>((r) => ch.onMessage(r));
    ch.send("こんにちは");
    expect(await got).toBe("こんにちは");
    let closed = 0;
    ch.onClose(() => closed++);
    ch.close();
    expect(closed).toBe(1);
    await d.ended();
    expect(procs[0]?.exitCode).toBe(0);
  });

  test("合図の前の wsl.exe の警告は、通信とみなさない", async () => {
    const js = `process.stdout.write(Buffer.from("wsl: 警告\\r\\n", "utf16le")); await import(${JSON.stringify(echo)});`;
    const ch = await dialer(["-e", js]).d.dial();
    const got = new Promise<string>((r) => ch.onMessage(r));
    ch.send("a");
    expect(await got).toBe("a");
  });

  test("合図の前に終わったら、wsl.exe の文を添えて投げる", async () => {
    const js = `process.stdout.write(Buffer.from("その名前のものはありません。\\r\\n", "utf16le"), () => process.exit(1));`;
    const e = await dialer(["-e", js])
      .d.dial()
      .catch((x: unknown) => x);
    expect((e as Error).message).toBe(
      "WSL（Ubuntu）の tsumugi を起動できません: exit status 1 その名前のものはありません。",
    );
  });

  test("合図が来なければ、止めて投げる", async () => {
    const e = await dialer(["-e", "setInterval(() => {}, 1000)"], { readyTimeoutMs: 300 })
      .d.dial()
      .catch((x: unknown) => x);
    expect((e as Error).message).toStartWith(
      "WSL（Ubuntu）の tsumugi を起動できません: 0.3 秒待っても準備ができません",
    );
    await exited(procs[0]);
    expect(procs[0]?.killed).toBe(true);
  });

  test("待つあいだに取り消されたら、止めて signal.reason で投げる", async () => {
    const reason = new Error("取り消し");
    const ctrl = new AbortController();
    const dialing = dialer(["-e", "setInterval(() => {}, 1000)"]).d.dial(ctrl.signal);
    ctrl.abort(reason);
    await expect(dialing).rejects.toBe(reason);
    expect(procs[0]?.killed).toBe(true);
  });

  test("相手が異常終了したら閉じたことを知らせ、ログに残す", async () => {
    const js = `process.stdout.write("TSMGREDY"); setTimeout(() => { console.error("こわれた"); process.exit(3); }, 100);`;
    const ch = await dialer(["-e", js]).d.dial();
    await new Promise<void>((r) => ch.onClose(r));
    await exited(procs[0]);
    expect(warn.mock.calls.at(-1)).toEqual([
      "WSL の tsumugi が異常終了しました",
      { distro: "Ubuntu", code: 3, err: "こわれた" },
    ]);
  });

  test("閉じても相手が終わらなければ止める", async () => {
    const js = `process.stdout.write("TSMGREDY"); setInterval(() => {}, 1000);`;
    const ch = await dialer(["-e", js], { stopTimeoutMs: 200 }).d.dial();
    ch.close();
    await exited(procs[0]);
    expect(procs[0]?.killed).toBe(true);
  });
});
