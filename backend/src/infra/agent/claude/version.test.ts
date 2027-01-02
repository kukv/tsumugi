import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ConflictError } from "../../../domain/errors";
import { checkVersion, requireMinVersion, testedVersion } from "./version";

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tsumugi-claude-"));
  temps.push(dir);
  return dir;
}

// 偽の claude は、テストを流している bun を shebang にしたスクリプト(sh を使わない)。
// Windows は .exe しか起動しないので飛ばす。
const onWindows = process.platform === "win32";

// `--version` で out を書いて終わる偽の claude を作り、そのパスを返す。
function fakeClaude(out: string): string {
  const p = path.join(tempDir(), "claude");
  writeFileSync(p, `#!${process.execPath}\nconsole.log(${JSON.stringify(out)});\n`);
  chmodSync(p, 0o755);
  return p;
}

describe("TestCheckVersion", () => {
  test.skipIf(onWindows)("CheckVersion", async () => {
    let got = await checkVersion(fakeClaude(`${testedVersion} (Claude Code)`));
    expect(got).toEqual({ version: testedVersion, warning: "" });

    got = await checkVersion(fakeClaude("9.9.9 (Claude Code)"));
    expect(got).toEqual({
      version: "9.9.9",
      warning: "動作を確認した Claude Code は 2.1.358 です（いまは 9.9.9）。動きが違うかもしれません。",
    });

    got = await checkVersion(fakeClaude(""));
    expect(got).toEqual({
      version: undefined,
      warning: "Claude Code の版を読み取れませんでした。動作を確認したのは 2.1.358 です。",
    });
  });

  test("実行できないときはエラー", async () => {
    const bin = path.join(tempDir(), "none");
    await expect(checkVersion(bin)).rejects.toThrow(`${bin} --version: `);
  });
});

describe("TestRequireMinVersionCanceled", () => {
  test("RequireMinVersionCanceled", async () => {
    const ac = new AbortController();
    ac.abort();
    // 取り消されていれば claude を起動せず、版が古いとは言わずに signal.reason を投げる
    const err = await requireMinVersion(process.execPath, ac.signal).catch((e: unknown) => e);
    expect(err).toBe(ac.signal.reason);
  });
});

describe("requireMinVersion", () => {
  const refuse = (shown: string) =>
    `いまの状態ではできません: Claude Code のバージョンが古いため、エージェントを起動できません(2.1.327 以降が必要です。現在は ${shown})。claude update で更新してください。`;

  for (const [name, out, shown] of [
    ["古い版", "2.1.326 (Claude Code)", "2.1.326"],
    ["読めない版", "garbage", "不明"],
  ] as const) {
    test.skipIf(onWindows)(name, async () => {
      const err = await requireMinVersion(fakeClaude(out)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(refuse(shown));
    });
  }

  test("claude を実行できないときは、版が古いではなく実行できない旨を言う", async () => {
    const bin = path.join(tempDir(), "claude-missing");
    const err = await requireMinVersion(bin).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    const msg = (err as Error).message;
    expect(msg).toStartWith(
      `いまの状態ではできません: Claude Code（claude）を実行できません。インストールと PATH を確認してください: ${bin} --version: `,
    );
    expect(msg).not.toContain("バージョンが古い");
  });

  test.skipIf(!onWindows)("Windows で PATH に claude.cmd しか無ければ、起こさずに、実行できない旨を言う", async () => {
    const dir = tempDir();
    const ran = path.join(dir, "ran.txt");
    writeFileSync(path.join(dir, "claude.cmd"), `@echo x> "${ran}"\r\n@echo ${testedVersion} (Claude Code)\r\n`);
    const before = process.env["PATH"];
    process.env["PATH"] = dir;
    try {
      const err = await requireMinVersion("claude").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(
        'いまの状態ではできません: Claude Code（claude）を実行できません。インストールと PATH を確認してください: claude --version: exec: "claude": executable file not found in %PATH%',
      );
      expect(existsSync(ran)).toBe(false);
    } finally {
      if (before === undefined) delete process.env["PATH"];
      else process.env["PATH"] = before;
    }
  });

  test.skipIf(onWindows)("0 でない終了コードのときも、実行できない旨を言う", async () => {
    const p = path.join(tempDir(), "claude");
    writeFileSync(p, `#!${process.execPath}\nprocess.exit(3);\n`);
    chmodSync(p, 0o755);
    const err = await requireMinVersion(p).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    const msg = (err as Error).message;
    expect(msg).toStartWith(
      `いまの状態ではできません: Claude Code（claude）を実行できません。インストールと PATH を確認してください: ${p} --version: `,
    );
    expect(msg).not.toContain("バージョンが古い");
  });

  for (const v of ["2.1.327 (Claude Code)", "2.1.358 (Claude Code)", "2.10.0 (Claude Code)", "3.0.0"]) {
    test.skipIf(onWindows)(`${v} は通す`, async () => {
      await requireMinVersion(fakeClaude(v));
    });
  }
});
