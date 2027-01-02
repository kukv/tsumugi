import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type GroupProcess, killPosixTree, lookPath, readSync, run, spawnGroup } from "./proc";

// 外のコマンドには、Mac でも Windows でも同じに動くこのテストの実行環境(bun)を使う。cmd.exe と sh を通さない。
const node = process.execPath;

function script(js: string): string[] {
  return ["-e", js];
}

function tempDir(): string {
  // macOS の tmpdir は /var → /private/var の symlink なので、子が見る cwd と比べられるよう実体のパスにする
  return realpathSync(mkdtempSync(path.join(tmpdir(), "tsumugi-proc-")));
}

// pid のプロセスが生きているか(シグナル 0 は送らずに確かめるだけ)。
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// 投げたエラーを返す(DOMException の name は prototype の getter なので、toMatchObject では見えない)。
async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error("投げなかった");
    },
    (e: unknown) => e,
  );
}

function nameOf(e: unknown): string {
  return e instanceof Error || e instanceof DOMException ? e.name : String(e);
}

async function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (cond()) return true;
    await Bun.sleep(20);
  }
  return cond();
}

describe("run", () => {
  test("終了コードと標準出力・標準エラーが取れる", async () => {
    const got = await run(
      node,
      script('process.stdout.write("出力"); process.stderr.write("エラー"); process.exit(3)'),
    );
    expect(got).toEqual({ code: 3, stdout: "出力", stderr: "エラー" });
  });

  test("引数の空白と ' と \" と日本語とシェルの記号がそのまま渡る", async () => {
    const args = ["a b", "it's", 'say "hi"', "日本語 の パス", "$HOME", "%PATH%", "a;b|c&d", "", "*"];
    const got = await run(node, [...script("process.stdout.write(JSON.stringify(process.argv.slice(1)))"), ...args]);
    expect(got.code).toBe(0);
    expect(JSON.parse(got.stdout)).toEqual(args);
  });

  test("cwd が効く", async () => {
    const dir = tempDir();
    try {
      const sub = path.join(dir, "空白 と 日本語");
      await run(node, script(`require("node:fs").mkdirSync(${JSON.stringify(sub)})`));
      const got = await run(node, script("process.stdout.write(process.cwd())"), { cwd: sub });
      expect(got.stdout).toBe(sub);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("env はこのプロセスの環境変数に足す(同じ名前は上書きする)", async () => {
    process.env["TSUMUGI_PROC_TEST_KEEP"] = "残る";
    process.env["TSUMUGI_PROC_TEST_OVER"] = "前";
    try {
      const got = await run(
        node,
        script(
          "const e = process.env; process.stdout.write(JSON.stringify([e.TSUMUGI_PROC_TEST_KEEP, e.TSUMUGI_PROC_TEST_OVER, e.TSUMUGI_PROC_TEST_NEW]))",
        ),
        { env: { TSUMUGI_PROC_TEST_OVER: "後", TSUMUGI_PROC_TEST_NEW: "新しい 値" } },
      );
      expect(JSON.parse(got.stdout)).toEqual(["残る", "後", "新しい 値"]);
    } finally {
      delete process.env["TSUMUGI_PROC_TEST_KEEP"];
      delete process.env["TSUMUGI_PROC_TEST_OVER"];
    }
  });

  test.skipIf(process.platform !== "win32")(
    "Windows では env の名前の大文字と小文字を区別せずに上書きする",
    async () => {
      const got = await run(node, script("process.stdout.write(process.env.PATH)"), { env: { path: "上書き" } });
      expect(got.stdout).toBe("上書き");
    },
  );

  test("stdin を渡せる", async () => {
    const got = await run(
      node,
      script(
        'let s = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (d) => (s += d)); process.stdin.on("end", () => process.stdout.write(s.toUpperCase()))',
      ),
      { stdin: "abc 日本語\n" },
    );
    expect(got.stdout).toBe("ABC 日本語\n");
  });

  test("stdin を読まずに終わっても投げない", async () => {
    const got = await run(node, script("process.exit(0)"), { stdin: "x".repeat(1 << 20) });
    expect(got.code).toBe(0);
  });

  test("stdin を渡さなければ空の入力になる(待ち続けない)", async () => {
    const got = await run(
      node,
      script(
        'let n = 0; process.stdin.on("data", (d) => (n += d.length)); process.stdin.on("end", () => process.stdout.write(String(n)))',
      ),
    );
    expect(got.stdout).toBe("0");
  });

  test("UTF-8 の文字が出力の区切りをまたいでも崩れない", async () => {
    const got = await run(
      node,
      script(
        'const b = Buffer.from("あ"); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 50)',
      ),
    );
    expect(got.stdout).toBe("あ");
  });

  test("コマンドが終わったのに孫が出力を持ったままなら、waitDelay(2 秒)で切り上げてパイプを閉じる", async () => {
    const dir = tempDir();
    try {
      const closedFile = path.join(dir, "closed");
      // 孫は出力を受け継いで書き続け、書けなくなったら(親の側のパイプが閉じたら)印のファイルを書いて終わる
      const grandchild = [
        `const fs = require("node:fs");`,
        `process.stdout.on("error", () => { fs.writeFileSync(${JSON.stringify(closedFile)}, "closed"); process.exit(0); });`,
        `setInterval(() => process.stdout.write("."), 50);`,
        `setTimeout(() => process.exit(1), 20000);`,
      ].join(" ");
      const at = Date.now();
      // 孫は detached にする(Windows で中間の子のジョブごと止まらず、POSIX でもプロセスグループから外れ、パイプを持ったまま生き続けるように)
      const got = await run(
        node,
        script(
          `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "inherit", detached: true, windowsHide: true }); process.stdout.write(c.pid + "\\n"); setTimeout(() => process.exit(0), 100)`,
        ),
      );
      const took = Date.now() - at;
      const pid = Number(got.stdout.split("\n")[0]);
      try {
        expect(got.code).toBe(0);
        // waitDelay(2 秒)の少しあとに決着する
        expect(took).toBeGreaterThanOrEqual(1900);
        expect(took).toBeLessThan(6000);
        // 孫が書けなくなる = 親の側のパイプが閉じた。そのあとは溜めない(決着のあとで data が来ても結果は変わらない)
        expect(
          await waitFor(() => {
            try {
              return readFileSync(closedFile, "utf8") === "closed";
            } catch {
              return false;
            }
          }, 5000),
        ).toBe(true);
      } finally {
        // pid が 0 や NaN(子が pid を書く前に落ちた)なら送らない。process.kill(0) は自分のプロセスグループに送る
        if (pid > 0 && alive(pid)) process.kill(pid);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);

  test.skipIf(process.platform !== "win32")(
    "Windows では作業ディレクトリの実行ファイルを探さず、PATH の上の .exe を拡張子なしで見つける",
    async () => {
      const dir = tempDir();
      try {
        copyFileSync(node, path.join(dir, "tsumugi-probe.exe"));
        await expect(run("tsumugi-probe", script("0"), { cwd: dir })).rejects.toThrow(
          'exec: "tsumugi-probe": executable file not found in %PATH%',
        );
        const got = await run("tsumugi-probe", script('process.stdout.write("ok")'), {
          cwd: dir,
          env: { PATH: `${dir};${process.env["PATH"] ?? ""}` },
        });
        expect(got).toEqual({ code: 0, stdout: "ok", stderr: "" });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform !== "win32")(
    "Windows では PATH の調べられない項目(ファイル・名前に使えない文字・長すぎる名前)を飛ばし、そのあとの .exe を見つける",
    async () => {
      const dir = tempDir();
      try {
        const bin = path.join(dir, "bin");
        mkdirSync(bin);
        copyFileSync(node, path.join(bin, "tsumugi-probe.exe"));
        // ディレクトリでなくファイルを指す項目、Windows の名前に使えない文字を含む項目、名前の長さの上限(255)を超える項目
        const file = path.join(dir, "not-a-dir");
        writeFileSync(file, "");
        const bad = path.join(dir, "bad<>|");
        const long = path.join(dir, "x".repeat(300));
        const got = await run("tsumugi-probe", script('process.stdout.write("ok")'), {
          env: { PATH: `${file};${bad};${long};${bin}` },
        });
        expect(got).toEqual({ code: 0, stdout: "ok", stderr: "" });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("無いコマンドは投げる", async () => {
    const p = run("tsumugi-no-such-command", ["x"]);
    await expect(p).rejects.toThrow('exec: "tsumugi-no-such-command": ');
  });

  test("無い cwd は投げる", async () => {
    const dir = tempDir();
    rmSync(dir, { recursive: true, force: true });
    await expect(run(node, script("0"), { cwd: dir })).rejects.toThrow(Error);
  });

  test("始める前に取り消されていれば、起動せずに取り消しのエラーで投げる", async () => {
    const ac = new AbortController();
    ac.abort();
    expect(nameOf(await rejection(run(node, script("0"), { signal: ac.signal })))).toBe("AbortError");
  });
});

describe("Review Focus", () => {
  // 2: 長く止まるコマンドを取り消すと、Promise が取り消しのエラーで終わり、子のプロセスが残らない
  test("止まったままのコマンドを取り消すと、取り消しのエラーで投げ、子が残らない", async () => {
    const dir = tempDir();
    try {
      const pidFile = path.join(dir, "pid");
      const ac = new AbortController();
      const p = run(
        node,
        script(
          `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000)`,
        ),
        { signal: ac.signal },
      );
      const started = await waitFor(() => {
        try {
          return readFileSync(pidFile, "utf8") !== "";
        } catch {
          return false;
        }
      }, 10000);
      expect(started).toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8"));
      expect(alive(pid)).toBe(true);

      const at = Date.now();
      ac.abort();
      expect(nameOf(await rejection(p))).toBe("AbortError");
      expect(Date.now() - at).toBeLessThan(5000);
      expect(alive(pid)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("AbortSignal.timeout で切れたときは TimeoutError で投げる", async () => {
    const e = await rejection(run(node, script("setTimeout(() => {}, 60000)"), { signal: AbortSignal.timeout(200) }));
    expect(nameOf(e)).toBe("TimeoutError");
  });

  test("終わったあとで取り消しても結果は変わらない", async () => {
    const ac = new AbortController();
    const got = await run(node, script('process.stdout.write("ok")'), { signal: ac.signal });
    ac.abort();
    expect(got).toEqual({ code: 0, stdout: "ok", stderr: "" });
  });
});

// 起動した子(と孫)が pid を 1 行ずつ書くファイルを、want 行になるまで待って読む。
async function pids(file: string, want: number): Promise<number[]> {
  const read = () => {
    try {
      return readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map(Number);
    } catch {
      return [];
    }
  };
  expect(await waitFor(() => read().length >= want, 10000)).toBe(true);
  return read();
}

// 子は孫を 1 つ起動し(detached にしないので同じグループ・同じ木に入る)、自分と孫の pid を書く。
// ignoreTerm なら孫は SIGTERM を無視する(SIGKILL でしか止まらない)。exitAfter ms たつと子だけ終わる(0 なら終わらない)。
// parentIgnoreTerm なら子が SIGTERM を無視する。
// detachGrandchild なら孫を別のプロセスグループの長にする。
// exitAtFile があれば、子は exitAfter で終わる直前に、その時刻(Date.now())を書く。
function parentScript(
  pidFile: string,
  opts: {
    ignoreTerm?: boolean;
    parentIgnoreTerm?: boolean;
    detachGrandchild?: boolean;
    exitAfter?: number;
    exitAtFile?: string;
  } = {},
): string[] {
  const grandchild = [
    opts.ignoreTerm === true ? 'process.on("SIGTERM", () => {});' : "",
    `require("node:fs").appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
    "setTimeout(() => {}, 60000);",
  ].join(" ");
  return script(
    [
      `const fs = require("node:fs");`,
      opts.parentIgnoreTerm === true ? 'process.on("SIGTERM", () => {});' : "",
      `fs.appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
      `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore", windowsHide: true, detached: ${opts.detachGrandchild === true} });`,
      opts.exitAfter
        ? `setTimeout(() => { ${opts.exitAtFile ? `fs.writeFileSync(${JSON.stringify(opts.exitAtFile)}, String(Date.now()));` : ""} process.exit(0); }, ${opts.exitAfter});`
        : "setTimeout(() => {}, 60000);",
    ].join(" "),
  );
}

function exited(p: GroupProcess): Promise<{ code: number | null; signal: string | null }> {
  return new Promise((resolve) => p.once("exit", (code, signal) => resolve({ code, signal })));
}

describe("spawnGroup", () => {
  test("stdin に書いたものを子が読み、stdout と stderr に書いたものが読める", async () => {
    const p = spawnGroup(
      node,
      script(
        'process.stdin.setEncoding("utf8"); process.stdin.on("data", (d) => { process.stdout.write(d.toUpperCase()); process.stderr.write("err"); process.exit(4); })',
      ),
      { env: process.env },
    );
    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    p.stdout.on("data", (b: Buffer) => out.push(b));
    p.stderr.on("data", (b: Buffer) => errOut.push(b));
    const done = exited(p);
    p.stdin.write("abc 日本語\n");
    expect(await done).toEqual({ code: 4, signal: null });
    expect(p.exitCode).toBe(4);
    expect(p.killed).toBe(false);
    expect(typeof p.pid).toBe("number");
    await waitFor(() => out.length > 0 && errOut.length > 0, 2000);
    expect(Buffer.concat(out).toString("utf8")).toBe("ABC 日本語\n");
    expect(Buffer.concat(errOut).toString("utf8")).toBe("err");
  });

  test("cwd と env が効く(env は環境変数の全部で、このプロセスのものに重ねない)", async () => {
    const dir = tempDir();
    process.env["TSUMUGI_PROC_TEST_PARENT"] = "親";
    try {
      const p = spawnGroup(
        node,
        script(
          "process.stdout.write(JSON.stringify([process.cwd(), process.env.TSUMUGI_PROC_TEST_NEW, process.env.TSUMUGI_PROC_TEST_PARENT ?? null]))",
        ),
        {
          cwd: dir,
          env: { PATH: process.env["PATH"], TSUMUGI_PROC_TEST_NEW: "新しい 値", TSUMUGI_PROC_TEST_UNSET: undefined },
        },
      );
      const out: Buffer[] = [];
      p.stdout.on("data", (b: Buffer) => out.push(b));
      await exited(p);
      await waitFor(() => out.length > 0, 2000);
      expect(JSON.parse(Buffer.concat(out).toString("utf8"))).toEqual([dir, "新しい 値", null]);
    } finally {
      delete process.env["TSUMUGI_PROC_TEST_PARENT"];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("無いコマンドは error で知らせる", async () => {
    const p = spawnGroup("/tsumugi-no-such-dir/tsumugi-no-such-command", [], { env: process.env });
    const e = await new Promise<Error>((resolve) => p.once("error", resolve));
    expect(e).toBeInstanceOf(Error);
    expect(p.kill("SIGTERM")).toBe(false);
  });
});

describe("lookPath", () => {
  test.skipIf(process.platform === "win32")(
    "POSIX では PATH の実行できるファイルを見つけ、実行できないファイル・ディレクトリ・作業ディレクトリ・相対の項目は見ない",
    () => {
      const dir = tempDir();
      const cwd = process.cwd();
      try {
        const noExec = path.join(dir, "noexec");
        const isDir = path.join(dir, "isdir");
        const bin = path.join(dir, "bin");
        for (const d of [noExec, path.join(isDir, "tsumugi-probe"), bin]) mkdirSync(d, { recursive: true });
        writeFileSync(path.join(noExec, "tsumugi-probe"), "#!/bin/sh\n");
        chmodSync(path.join(noExec, "tsumugi-probe"), 0o644);
        writeFileSync(path.join(bin, "tsumugi-probe"), "#!/bin/sh\n");
        chmodSync(path.join(bin, "tsumugi-probe"), 0o755);
        expect(lookPath("tsumugi-probe", { PATH: `${noExec}:${isDir}:${bin}` })).toBe(path.join(bin, "tsumugi-probe"));

        // 作業ディレクトリ(空の項目・"."・相対の項目)は見ない
        process.chdir(bin);
        for (const p of ["", ".", "bin", `:${noExec}`]) {
          expect(() => lookPath("tsumugi-probe", { PATH: p })).toThrow(
            'exec: "tsumugi-probe": executable file not found in $PATH',
          );
        }
        expect(() => lookPath("tsumugi-probe", {})).toThrow(
          'exec: "tsumugi-probe": executable file not found in $PATH',
        );
        // 区切りがあれば探さずにそのまま
        expect(lookPath("./tsumugi-probe", { PATH: "" })).toBe("./tsumugi-probe");
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform !== "win32")(
    "Windows では PATH の上の .exe を拡張子なしで見つけ、作業ディレクトリは見ない",
    () => {
      const dir = tempDir();
      try {
        copyFileSync(node, path.join(dir, "tsumugi-probe.exe"));
        expect(lookPath("tsumugi-probe", { PATH: dir })).toBe(path.join(dir, "tsumugi-probe.exe"));
        expect(() => lookPath("tsumugi-probe", { PATH: "" })).toThrow(
          'exec: "tsumugi-probe": executable file not found in %PATH%',
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("Review Focus 3", () => {
  // 「止める」・アプリの終了で、claude とその子のコマンド(長く動く sleep など)が残らない。
  // POSIX はグループへのシグナル、Windows は taskkill /T /F で木ごと止める。
  test("kill すると、子だけでなく孫も残らない", async () => {
    const dir = tempDir();
    try {
      const pidFile = path.join(dir, "pids");
      const p = spawnGroup(node, parentScript(pidFile), { env: process.env });
      const [child, grandchild] = await pids(pidFile, 2);
      expect(alive(child ?? 0) && alive(grandchild ?? 0)).toBe(true);
      const done = exited(p);
      expect(p.kill("SIGTERM")).toBe(true);
      expect(p.killed).toBe(true);
      await done;
      try {
        expect(await waitFor(() => !alive(child ?? 0) && !alive(grandchild ?? 0), 5000)).toBe(true);
      } finally {
        for (const pid of [child, grandchild])
          if (pid !== undefined && pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);

  test("取り消すと、子と孫が残らない", async () => {
    const dir = tempDir();
    try {
      const pidFile = path.join(dir, "pids");
      const ac = new AbortController();
      const p = spawnGroup(node, parentScript(pidFile), { env: process.env, signal: ac.signal });
      const [child, grandchild] = await pids(pidFile, 2);
      const done = exited(p);
      ac.abort();
      await done;
      try {
        expect(await waitFor(() => !alive(child ?? 0) && !alive(grandchild ?? 0), 5000)).toBe(true);
      } finally {
        for (const pid of [child, grandchild])
          if (pid !== undefined && pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);

  // 子だけに送ると、子が終わったあとの片づけ(下のテスト)で孫も止まってしまい見分けられないので、子が SIGTERM を無視する形で見る
  test.skipIf(process.platform === "win32")(
    "POSIX では kill のシグナルがグループ全体に届く(子が無視しても孫に届く)",
    async () => {
      const dir = tempDir();
      try {
        const pidFile = path.join(dir, "pids");
        const p = spawnGroup(node, parentScript(pidFile, { parentIgnoreTerm: true }), { env: process.env });
        const [child, grandchild] = await pids(pidFile, 2);
        try {
          expect(p.kill("SIGTERM")).toBe(true);
          expect(await waitFor(() => !alive(grandchild ?? 0), 5000)).toBe(true);
          expect(alive(child ?? 0)).toBe(true);
          const done = exited(p);
          expect(p.kill("SIGKILL")).toBe(true);
          expect((await done).signal).toBe("SIGKILL");
          expect(p.signalCode).toBe("SIGKILL");
        } finally {
          for (const pid of [child, grandchild])
            if (pid !== undefined && pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    15000,
  );

  // 段階 7: 片づけが上限に当たったら、すぐ終えるので同期で止める。子も孫も SIGTERM を無視しても残らない
  test.skipIf(process.platform === "win32")(
    "killSync はグループごと止める",
    async () => {
      const dir = tempDir();
      try {
        const pidFile = path.join(dir, "pids");
        const p = spawnGroup(node, parentScript(pidFile, { ignoreTerm: true, parentIgnoreTerm: true }), {
          env: process.env,
        });
        const [child, grandchild] = await pids(pidFile, 2);
        try {
          const done = exited(p);
          p.killSync();
          expect(p.killed).toBe(true);
          expect((await done).signal).toBe("SIGKILL");
          expect(await waitFor(() => !alive(child ?? 0) && !alive(grandchild ?? 0), 5000)).toBe(true);
          // 終わったあとに呼んでも投げない
          expect(() => p.killSync()).not.toThrow();
        } finally {
          for (const pid of [child, grandchild])
            if (pid !== undefined && pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    15000,
  );

  // 子が終わったあと残った孫に SIGTERM → 1 秒 → SIGKILL。exit を知らせるのは片づけのあと
  test.skipIf(process.platform === "win32")(
    "子が先に終わると、SIGTERM を無視する孫も 1 秒の猶予のあと SIGKILL で止め、それから exit を知らせる",
    async () => {
      const dir = tempDir();
      try {
        const pidFile = path.join(dir, "pids");
        const exitAtFile = path.join(dir, "exit-at");
        const p = spawnGroup(node, parentScript(pidFile, { ignoreTerm: true, exitAfter: 1000, exitAtFile }), {
          env: process.env,
        });
        const done = exited(p);
        const [child, grandchild] = await pids(pidFile, 2);
        try {
          expect(await done).toEqual({ code: 0, signal: null });
          const notifiedAt = Date.now();
          // 子が自分で終わった時刻から測る(遅い CI で、孫の pid を読むまでの遅れに左右されないように)
          const childExitAt = Number(readFileSync(exitAtFile, "utf8"));
          // 孫は SIGTERM を無視するので、exit を知らせるのは猶予(1 秒)が過ぎて SIGKILL を送ったあと
          expect(notifiedAt - childExitAt).toBeGreaterThanOrEqual(900);
          // SIGKILL は送ったあと少しして届く(回収されるまで kill(pid, 0) は通る)ので、すぐに消えることを見る
          expect(await waitFor(() => !alive(grandchild ?? 0) && !alive(child ?? 0), 1000)).toBe(true);
        } finally {
          for (const pid of [child, grandchild])
            if (pid !== undefined && pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    15000,
  );
});

// ps を流せない環境(サンドボックスの中など)では、子孫を調べられない
const canList = (() => {
  if (process.platform === "win32") return false;
  try {
    return readSync("/bin/ps", ["-axo", "pid="], 5000) !== "";
  } catch {
    return false;
  }
})();

// Windows の Git Bash。無ければ undefined。
const bash = [String.raw`C:\Program Files\Git\bin\bash.exe`].find((f) => process.platform === "win32" && existsSync(f));

// killLeft は、テストのあとに残ったものを止める。
function killLeft(all: readonly number[]): void {
  for (const pid of all) if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
}

const forces = [
  ["kill", (p: GroupProcess) => void p.kill("SIGKILL")],
  ["killSync", (p: GroupProcess) => p.killSync()],
] as const;

describe("強制で止める", () => {
  // Codex は、コマンドを自分と別のプロセスグループで動かす
  for (const [name, force] of forces) {
    test.skipIf(!canList)(
      `POSIX の ${name} は、別のグループの子孫も止め、別の CLI とその子孫、無関係なプロセスは止めない`,
      async () => {
        const dir = tempDir();
        const all: number[] = [];
        try {
          const start = async (file: string) => {
            const p = spawnGroup(
              node,
              parentScript(path.join(dir, file), { ignoreTerm: true, detachGrandchild: true }),
              {
                env: process.env,
              },
            );
            const got = await pids(path.join(dir, file), 2);
            all.push(...got);
            return { p, got };
          };
          const target = await start("target");
          const other = await start("other");
          // spawnGroup を通さずに起こした、どの CLI の子孫でもないもの
          const stranger = Bun.spawn([node, "-e", "setTimeout(() => {}, 60000)"]);
          all.push(stranger.pid);

          const done = exited(target.p);
          force(target.p);
          expect((await done).signal).toBe("SIGKILL");
          expect(await waitFor(() => !target.got.some(alive), 5000)).toBe(true);
          expect([...other.got, stranger.pid].map(alive)).toEqual([true, true, true]);
        } finally {
          killLeft(all);
          rmSync(dir, { recursive: true, force: true });
        }
      },
      20000,
    );

    // Git Bash の中で bash が起こしたコマンドは、Windows の親子が途中で切れて taskkill /T でたどれない
    test.skipIf(bash === undefined)(
      `Windows の ${name} は、Git Bash の中の子孫も止め、別の CLI とその子孫、無関係なプロセスは止めない`,
      async () => {
        const dir = tempDir();
        const all: number[] = [];
        try {
          const start = async (name: string) => {
            const file = path.join(dir, name);
            writeFileSync(`${file}.sh`, 'cat /proc/$$/winpid >> "$1"\nfor i in $(seq 240); do sleep 0.25; done\n');
            const p = spawnGroup(bash ?? "", ["-c", `bash '${name}.sh' '${name}'; echo end`], {
              cwd: dir,
              env: process.env,
              gitBash: bash,
            });
            const got = await pids(file, 1);
            all.push(...got);
            return { p, got };
          };
          const target = await start("target");
          const other = await start("other");
          const stranger = Bun.spawn([node, "-e", "setTimeout(() => {}, 60000)"]);
          all.push(stranger.pid);

          expect(target.got.every(alive)).toBe(true);
          const done = exited(target.p);
          const t0 = new Date().toISOString();
          force(target.p);
          console.log(
            "DIAG 止めた",
            name,
            t0,
            new Date().toISOString(),
            "target",
            target.p.pid,
            target.got,
            "other",
            other.p.pid,
            other.got,
          );
          await done;
          expect(await waitFor(() => !target.got.some(alive), 5000)).toBe(true);
          expect([...other.got, stranger.pid].map(alive)).toEqual([true, true]);
          const otherDone = exited(other.p);
          other.p.killSync();
          await otherDone;
          console.log("DIAG 本体は通った", new Date().toISOString());
        } finally {
          killLeft(all);
          // 止めたものが作業場所を放すまで、フォルダは消せない(EBUSY)。短い sleep が終わるのも待つ
          const remove = () => {
            try {
              rmSync(dir, { recursive: true, force: true });
              return true;
            } catch {
              return false;
            }
          };
          const removed = await waitFor(remove, 10000);
          if (!removed) {
            // 一時的な調べ: 何がフォルダを放さないか
            try {
              rmSync(dir, { recursive: true, force: true });
            } catch (e) {
              console.log("DIAG rm", e);
            }
            console.log("DIAG 記録した pid", all, "自分", process.pid);
            const cim =
              "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToString('HH:mm:ss.fff')) $($_.Name) $($_.CommandLine)\" }";
            console.log("DIAG win\n", (await run("powershell", ["-NoProfile", "-Command", cim])).stdout);
          }
          expect(removed).toBe(true);
        }
      },
      30000,
    );
  }

  // 調べる前に SIGSTOP を送るので、調べるのに失敗しても、止まったままのものを残さない
  for (const [why, list] of [
    [
      "投げても",
      () => {
        throw new Error("ps");
      },
    ],
    ["時間切れでも", () => readSync(node, script("setTimeout(() => {}, 60000)"), 200)],
    ["0 以外で終わっても", () => readSync(node, script("process.exit(1)"), 10000)],
    ["読めないものを返しても", () => "?\n\n-1 -1 -1\n"],
  ] as const) {
    test.skipIf(process.platform === "win32")(
      `POSIX では、子孫を調べるのが${why}、グループは SIGKILL で止まる`,
      async () => {
        const dir = tempDir();
        const all: number[] = [];
        try {
          const p = spawnGroup(
            node,
            parentScript(path.join(dir, "pids"), { ignoreTerm: true, parentIgnoreTerm: true }),
            {
              env: process.env,
            },
          );
          all.push(...(await pids(path.join(dir, "pids"), 2)));
          const done = exited(p);
          expect(killPosixTree(p.pid ?? 0, list)).toBe(true);
          expect((await done).signal).toBe("SIGKILL");
          expect(await waitFor(() => !all.some(alive), 5000)).toBe(true);
        } finally {
          killLeft(all);
          rmSync(dir, { recursive: true, force: true });
        }
      },
      20000,
    );
  }
});
