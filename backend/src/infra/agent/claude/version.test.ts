import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ConflictError, quote } from "../../../domain/errors";
import { checkVersion, parseVersion, requireMinVersion, testedVersion } from "./version";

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
// Windows は .exe しか起動しないので、Go と同じく飛ばす。
const onWindows = process.platform === "win32";

// `--version` で out を書いて終わる偽の claude を作り、そのパスを返す。
function fakeClaude(out: string): string {
  const p = path.join(tempDir(), "claude");
  writeFileSync(p, `#!${process.execPath}\nconsole.log(${JSON.stringify(out)});\n`);
  chmodSync(p, 0o755);
  return p;
}

describe("TestParseVersion", () => {
  const cases: [string, string][] = [
    ["2.1.353 (Claude Code)\n", "2.1.353"],
    ["2.1.353", "2.1.353"],
    ["", ""],
  ];
  for (const [input, want] of cases) {
    test(quote(input), () => {
      expect(parseVersion(input)).toBe(want);
    });
  }
});

describe("TestCheckVersion", () => {
  test.skipIf(onWindows)("CheckVersion", async () => {
    let got = await checkVersion(fakeClaude(`${testedVersion} (Claude Code)`));
    expect(got).toEqual({ version: { ok: true, value: testedVersion }, warning: "" });

    got = await checkVersion(fakeClaude("9.9.9 (Claude Code)"));
    expect(got).toEqual({
      version: { ok: true, value: "9.9.9" },
      warning: "動作を確認した Claude Code は 2.1.358 です（いまは 9.9.9）。動きが違うかもしれません。",
    });

    got = await checkVersion(fakeClaude(""));
    expect(got).toEqual({
      version: { ok: false },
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
    `いまの状態ではできません: Claude Code の版が古いため、エージェントを起動しません(2.1.295 以降が要ります。今は ${shown})。claude update で更新してください。`;

  for (const [name, out, shown] of [
    ["古い版", "2.1.294 (Claude Code)", "2.1.294"],
    ["読めない版", "garbage", "分かりません"],
  ] as const) {
    test.skipIf(onWindows)(name, async () => {
      const err = await requireMinVersion(fakeClaude(out)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(refuse(shown));
    });
  }

  test("claude が無い", async () => {
    const err = await requireMinVersion(path.join(tempDir(), "claude-missing")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(refuse("分かりません"));
  });

  for (const v of ["2.1.295 (Claude Code)", "2.1.358 (Claude Code)", "2.10.0 (Claude Code)", "3.0.0"]) {
    test.skipIf(onWindows)(`${v} は通す`, async () => {
      await requireMinVersion(fakeClaude(v));
    });
  }
});
