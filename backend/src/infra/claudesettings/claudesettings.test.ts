import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { ConflictError } from "../../domain/errors";
import { UserSettings } from "./claudesettings";

let dir = "";
const before = process.env["CLAUDE_CONFIG_DIR"];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tsumugi-claudesettings-"));
  process.env["CLAUDE_CONFIG_DIR"] = dir;
});

afterEach(() => {
  if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"];
  else process.env["CLAUDE_CONFIG_DIR"] = before;
  rmSync(dir, { recursive: true, force: true });
});

const write = (text: string) => writeFileSync(path.join(dir, "settings.json"), text);

describe("UserSettings", () => {
  test("場所は、CLAUDE_CONFIG_DIR が無ければホームの .claude", () => {
    expect(new UserSettings().file).toBe(path.join(dir, "settings.json"));
    delete process.env["CLAUDE_CONFIG_DIR"];
    expect(new UserSettings().file).toBe(path.join(homedir(), ".claude", "settings.json"));
  });

  test("外すコマンドと、拒否か確認の Bash の規則を読む", async () => {
    write(
      JSON.stringify({
        sandbox: { excludedCommands: ["docker *", 1] },
        permissions: { deny: ["Bash(kubectl delete *)", "Read(//x/**)"], ask: ["Bash"], allow: ["Bash(ls)"] },
      }),
    );
    expect(await new UserSettings().read()).toEqual({ excluded: ["docker *"], refused: ["kubectl delete *", "*"] });
  });

  test("ファイルか項目が無ければ、どれも空", async () => {
    expect(await new UserSettings().read()).toEqual({ excluded: [], refused: [] });
    write("{}");
    expect(await new UserSettings().read()).toEqual({ excluded: [], refused: [] });
  });

  test("ローカルの設定は読まない", async () => {
    writeFileSync(path.join(dir, "settings.local.json"), '{"sandbox":{"excludedCommands":["docker *"]}}');
    mkdirSync(path.join(dir, ".claude"));
    writeFileSync(path.join(dir, ".claude", "settings.json"), '{"sandbox":{"excludedCommands":["docker *"]}}');
    expect(await new UserSettings().read()).toEqual({ excluded: [], refused: [] });
  });

  test.each(["{", "[]", '{"permissions":{"deny":"Bash"}}', '{"sandbox":[]}'])(
    "読めない設定 %s は投げる",
    async (text) => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      write(text);
      const err = await new UserSettings().read().catch((e: unknown) => e);
      warn.mockRestore();
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(
        "いまの状態ではできません: 利用者の Claude の設定を読めないので、実行していません",
      );
    },
  );
});
