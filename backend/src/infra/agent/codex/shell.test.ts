import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { lookPath, run } from "../../proc/proc";
import { gitBash } from "../gitbash";
import { cleanup, tempDir, timeout } from "../helpers.test";
import { unwrapCommand, wrapCommand } from "./shell";

afterEach(cleanup);

const onWindows = process.platform === "win32";
const bash = String.raw`C:\Program Files\Git\bin\bash.exe`;

describe("TestWrapCommand", () => {
  test.each(["ls", "", `echo "a" '$b' \`c\`\n% ^ & | 日本語 😀`])("包んで戻すと元のコマンドになる %#", (command) => {
    const wrapped = wrapCommand(bash, command) ?? "";
    expect(wrapped).not.toContain('"');
    expect(unwrapCommand(wrapped)).toBe(command);
    expect(unwrapCommand(`"C:\\pwsh.exe" -NoProfile -Command "${wrapped}"`)).toBe(command);
  });

  test("パスの単引用符を逃がす", () => {
    // bun 1.4 は String.raw の中の ’ を逃がした形で渡すので、ふつうの文字列で書く
    expect(wrapCommand("C:\\it's\\a’b\\bash.exe", "ls")).toStartWith("& 'C:\\it''s\\a’’b\\bash.exe' -c ");
  });

  test("長すぎるコマンドは包まない", () => {
    expect(wrapCommand(bash, "a".repeat(30_000))).toBeUndefined();
  });

  test("包んだ形が無いか、2 つあれば戻さない", () => {
    const wrapped = wrapCommand(bash, "ls") ?? "";
    expect(unwrapCommand("ls")).toBeUndefined();
    expect(unwrapCommand(`${wrapped}; ${wrapped}`)).toBeUndefined();
    expect(unwrapCommand(wrapped.replace("bHM=", "bHM"))).toBeUndefined();
  });
});

const has = (cmd: string): boolean => {
  try {
    lookPath(cmd);
    return true;
  } catch {
    return false;
  }
};

// codex が起こすシェルごとに、包んだコマンドを渡す。
describe.skipIf(!onWindows)("TestWrappedCommandRuns", () => {
  const run1 = (shell: string, command: string, cwd: string) => {
    const wrapped = wrapCommand(gitBash(), command) ?? "";
    return run(shell, ["-NoProfile", "-Command", wrapped], { cwd });
  };

  for (const shell of ["powershell", "pwsh"]) {
    test.skipIf(!has(shell))(
      `${shell} では Git Bash で動き、終了コードと引用符が残る`,
      async () => {
        const r = await run1(shell, `printf '%s' "$BASH_VERSION|\\"a b\\"|日本語"; exit 7`, tempDir());
        expect(r.stdout).toMatch(/^\d.*\|"a b"\|日本語$/);
        expect(r.code).toBe(7);
      },
      timeout,
    );

    test.skipIf(!has(shell))(
      `${shell} で bash を起こせなければ失敗にする`,
      async () => {
        const wrapped = wrapCommand(path.join(tempDir(), "none.exe"), "true") ?? "";
        expect((await run(shell, ["-NoProfile", "-Command", wrapped])).code).not.toBe(0);
      },
      timeout,
    );
  }

  test(
    "cmd と Git Bash では、中身が動かずに失敗する",
    async () => {
      const dir = tempDir();
      const marker = path.join(dir, "ran");
      const wrapped = wrapCommand(gitBash(), "echo x > ran") ?? "";
      for (const r of [
        await run("cmd", ["/C", wrapped], { cwd: dir }),
        await run(gitBash(), ["-c", wrapped], { cwd: dir }),
      ]) {
        expect(r.code).not.toBe(0);
      }
      expect(existsSync(marker)).toBe(false);
    },
    timeout,
  );
});
