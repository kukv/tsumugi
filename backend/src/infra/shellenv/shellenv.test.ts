// ログインシェルの代わりに、一時ディレクトリに置いた偽のシェルを使う。利用者の $SHELL と dotfiles は起動しない。
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { importEnv, loginShellEnv, missingTools } from "./shellenv";

const saved = new Map<string, string | undefined>();
const temps: string[] = [];

function setenv(key: string, value: string): void {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  process.env[key] = value;
}

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeShell(body: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-shellenv-"));
  temps.push(dir);
  const p = path.join(dir, "fakesh");
  writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  return p;
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error("投げなかった");
    },
    (e: unknown) => e,
  );
}

// ログインシェルのテストは Windows 以外でだけ流す。
const unix = test.skipIf(process.platform === "win32");

describe("TestLoginShellEnv", () => {
  unix("LoginShellEnv", async () => {
    const sh = fakeShell(String.raw`printf 'motd ゴミ\nA=junk\0__TSUMUGI_ENV__A=1\0B=x y\0noequals\0C=\0'`);
    expect(await loginShellEnv(sh)).toEqual(["A=1", "B=x y", "C="]);
  });

  // 呼ぶ側の signal に 200ms の時間切れを渡し、「timed out」の文になることを確かめる。
  unix("時間切れ", async () => {
    const slow = fakeShell("exec sleep 10");
    const start = Date.now();
    const e = await rejection(loginShellEnv(slow, AbortSignal.timeout(200)));
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toContain("timed out");
    expect(Date.now() - start).toBeLessThan(5000);
  });

  unix("目印がない", async () => {
    expect(await rejection(loginShellEnv(fakeShell("echo hi")))).toBeInstanceOf(Error);
  });
});

describe("TestImport", () => {
  unix("Import", async () => {
    setenv("PATH", "/usr/bin");
    setenv("TSUMUGI_TEST_A", "");
    setenv(
      "SHELL",
      fakeShell(String.raw`printf '__TSUMUGI_ENV__PATH=/opt/x:/usr/bin\0TSUMUGI_TEST_A=1\0PWD=/elsewhere\0SHLVL=9\0'`),
    );
    setenv("PWD", "/keep");
    setenv("SHLVL", "1");
    await importEnv();
    expect(process.env["PATH"]).toBe("/opt/x:/usr/bin");
    expect(process.env["TSUMUGI_TEST_A"]).toBe("1");
    expect(process.env["PWD"]).toBe("/keep");
    expect(process.env["SHLVL"]).toBe("1");

    // PATH が空か無い結果は取り込まない。取り込まないことはログに残す(出力には出さない)
    setenv("SHELL", fakeShell(String.raw`printf '__TSUMUGI_ENV__PATH=\0TSUMUGI_TEST_A=2\0'`));
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await importEnv();
      expect(warn).toHaveBeenCalledWith("ログインシェルの環境変数に PATH が無いので取り込みません", expect.anything());
    } finally {
      warn.mockRestore();
    }
    expect(process.env["PATH"]).toBe("/opt/x:/usr/bin");
    expect(process.env["TSUMUGI_TEST_A"]).toBe("1");
  });
});

describe("missingTools", () => {
  test("見つからない道具だけを知らせる", () => {
    const only = (found: string) => (cmd: string) => {
      if (cmd !== found) throw new Error("無い");
      return cmd;
    };
    expect(missingTools((cmd) => cmd)).toEqual([]);
    expect(missingTools(only("git"))).toEqual([
      "GitHub CLI（gh）が見つかりません。PR の状態を確認できません。インストールと PATH を確認してください。",
    ]);
    expect(missingTools(only("gh"))).toEqual(["Git（git）が見つかりません。インストールと PATH を確認してください。"]);
  });
});
