import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../../domain/errors";
import { removeTemps, tempDir } from "../claude/testutil.test";
import { executable, requireMinVersion } from "./version";

afterEach(removeTemps);

// 偽の codex は、テストを流している bun を shebang にしたスクリプト。Windows は .exe しか起動しないので飛ばす。
const onWindows = process.platform === "win32";

function fakeCodex(body: string): string {
  const p = path.join(tempDir(), "codex");
  writeFileSync(p, `#!${process.execPath}\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

const printing = (out: string) => fakeCodex(`console.log(${JSON.stringify(out)});`);

describe("requireMinVersion", () => {
  for (const out of ["codex-cli 0.180.0", "codex-cli 0.180.1-alpha.2", "codex-cli 1.0.0"]) {
    test.skipIf(onWindows)(`${out} は通す`, async () => {
      await requireMinVersion(printing(out));
    });
  }

  for (const [out, shown] of [
    ["codex-cli 0.179.9", "0.179.9"],
    ["codex-cli 0.180.0-alpha.1", "0.180.0-alpha.1"],
    ["garbage", "不明"],
  ] as const) {
    test.skipIf(onWindows)(`${out} は断る`, async () => {
      const err = await requireMinVersion(printing(out)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(
        `いまの状態ではできません: Codex のバージョンが古いため、エージェントを起動できません（0.180.0 以降が必要です。現在は ${shown}）。Codex を更新してください。`,
      );
    });
  }

  test.skipIf(onWindows)("0 でない終了は、実行できないとして断る", async () => {
    const exe = fakeCodex("process.exit(3);");
    const err = await requireMinVersion(exe).catch((e: unknown) => e);
    expect((err as Error).message).toBe(
      `いまの状態ではできません: Codex（codex）を実行できません。インストールと PATH を確認してください: ${exe} --version: exit status 3`,
    );
  });

  test("取り消されていれば signal.reason を投げる", async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await requireMinVersion(process.execPath, ac.signal).catch((e: unknown) => e)).toBe(ac.signal.reason);
  });
});

describe("executable", () => {
  const find = () => {
    try {
      return executable("tsumugi-no-such-codex");
    } catch (e) {
      return e;
    }
  };

  test.skipIf(onWindows)("見つからなければ、インストールと PATH を案内する", () => {
    expect(find()).toBeInstanceOf(ConflictError);
    expect((find() as Error).message).toBe(
      'いまの状態ではできません: Codex（codex）を実行できません。インストールと PATH を確認してください: exec: "tsumugi-no-such-codex": executable file not found in $PATH',
    );
  });

  test.skipIf(!onWindows)("Windows では、codex.exe が入る入れ方を案内する", () => {
    expect(find()).toBeInstanceOf(ConflictError);
    expect((find() as Error).message).toBe(
      'いまの状態ではできません: codex.exe が見つかりません。npm で入れた Codex（codex.cmd）は起動できません。PowerShell で powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex" を実行して Codex をインストールし、tsumugi を再起動してください。',
    );
  });
});
