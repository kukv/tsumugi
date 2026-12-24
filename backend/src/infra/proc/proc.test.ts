import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { run } from "./proc";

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
    const got = await run(node, script('process.stdout.write("出力"); process.stderr.write("エラー"); process.exit(3)'));
    expect(got).toEqual({ code: 3, stdout: "出力", stderr: "エラー" });
  });

  test("0 で終われば code は 0", async () => {
    expect(await run(node, script('process.stdout.write("ok")'))).toEqual({ code: 0, stdout: "ok", stderr: "" });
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
          'const e = process.env; process.stdout.write(JSON.stringify([e.TSUMUGI_PROC_TEST_KEEP, e.TSUMUGI_PROC_TEST_OVER, e.TSUMUGI_PROC_TEST_NEW]))',
        ),
        { env: { TSUMUGI_PROC_TEST_OVER: "後", TSUMUGI_PROC_TEST_NEW: "新しい 値" } },
      );
      expect(JSON.parse(got.stdout)).toEqual(["残る", "後", "新しい 値"]);
    } finally {
      delete process.env["TSUMUGI_PROC_TEST_KEEP"];
      delete process.env["TSUMUGI_PROC_TEST_OVER"];
    }
  });

  test.skipIf(process.platform !== "win32")("Windows では env の名前の大文字と小文字を区別せずに上書きする", async () => {
    const got = await run(node, script("process.stdout.write(process.env.PATH)"), { env: { path: "上書き" } });
    expect(got.stdout).toBe("上書き");
  });

  test("stdin を渡せる", async () => {
    const got = await run(
      node,
      script('let s = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (d) => (s += d)); process.stdin.on("end", () => process.stdout.write(s.toUpperCase()))'),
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
      script('let n = 0; process.stdin.on("data", (d) => (n += d.length)); process.stdin.on("end", () => process.stdout.write(String(n)))'),
    );
    expect(got.stdout).toBe("0");
  });

  test("UTF-8 の文字が出力の区切りをまたいでも崩れない", async () => {
    const got = await run(
      node,
      script('const b = Buffer.from("あ"); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 50)'),
    );
    expect(got.stdout).toBe("あ");
  });

  test("コマンドが終わったのに孫が出力を持ったままなら、WaitDelay で切り上げてパイプを閉じる(Go の WaitDelay)", async () => {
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
        script(`require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000)`),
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
