import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import type { StartOptions } from "../../../app/session/cli";
import { ConflictError } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import { type GuardScope, reasonSecret, reasonUnapproved } from "../../../domain/guard/guard";
import * as model from "../../../domain/model/model";
import { run } from "../../proc/proc";
import { reasonFailed, reasonUnreadable } from "../guard";
import { cleanup, noSecret, scope, tempDir, timeout } from "../helpers.test";
import {
  type Denied,
  hookArgs,
  hookCommand,
  type HookInfo,
  judgeHook,
  type LaunchGuard,
  newOpenGuard,
  type Rewrite,
  trustHook,
} from "./guard";
import { unwrapCommand } from "./shell";

afterEach(cleanup);

const onWindows = process.platform === "win32";
const reject = (why: string) => `いまの状態ではできません: Codex のガードを用意できないため、起動できません。${why}`;

const input = (cwd: string, tool: string, toolInput: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput, cwd, ...extra });
type Output = {
  hookSpecificOutput: { hookEventName: string; permissionDecision: string; updatedInput: { command: string } };
};
const outputOf = (out: string) => (JSON.parse(out) as Output).hookSpecificOutput;
const patch = (...files: string[]) =>
  ["*** Begin Patch", ...files.flatMap((f) => [`*** Add File: ${f}`, "+x"]), "*** End Patch"].join("\n");

describe("TestJudgeHook", () => {
  const judge = (body: string, s: GuardScope, rewrite?: Rewrite) => judgeHook(body, s, rewrite);

  test("担当の中への編集とコマンドは通す", async () => {
    const wt = tempDir();
    const s = scope(wt);
    const ok = { code: 0, out: "", err: "" } as const;
    expect(await judge(input(wt, "apply_patch", { command: patch("a.txt", "b/c.txt") }), s)).toEqual(ok);
    expect(await judge(input(wt, "Bash", { command: "ls" }), s)).toEqual(ok);
    expect(await judge(input(wt, "mcp__tsumugi__ws_msg", { to: "lead" }), s)).toEqual(ok);
  });

  test("パッチのどれか 1 つでも担当の外なら断る", async () => {
    const wt = tempDir();
    const r = await judge(input(wt, "apply_patch", { command: patch("a.txt", "../b.txt") }), scope(wt));
    expect(r.code).toBe(2);
    expect(r.err).not.toBe("");
  });

  test("spec の承認の前は編集を断る", async () => {
    const wt = tempDir();
    const s = { ...scope(wt), approved: async () => false };
    expect((await judge(input(wt, "apply_patch", { command: patch("a.txt") }), s)).err).toBe(reasonUnapproved);
  });

  test("鍵の置き場所は、どの道具でも断る", async () => {
    const wt = tempDir();
    const key = path.join(noSecret.toString(), "key");
    for (const body of [
      input(wt, "apply_patch", { command: patch(key) }),
      input(wt, "Bash", { command: `cat '${key}'` }),
      input(wt, "mcp__fs__read", { path: key }),
    ]) {
      expect((await judge(body, scope(wt))).err).toBe(reasonSecret);
    }
  });

  test("読めない入力は断る", async () => {
    const wt = tempDir();
    const rows: [string, string][] = [
      ["{", reasonUnreadable],
      ["null", reasonUnreadable],
      [input(wt, "Bash", { command: ["ls"] }), reasonUnreadable],
      [input(wt, "Bash", undefined), reasonUnreadable],
      [input(wt, "Bash", { command: "ls" }, { hook_event_name: "PostToolUse" }), reasonUnreadable],
      [input("relative", "Bash", { command: "ls" }), reasonUnreadable],
      [input(wt, "apply_patch", { command: "x" }), "tsumugi: パッチの形が読めません。"],
      [
        input(wt, "Bash", { command: "ls" }, { tool_target_is_remote: true }),
        "tsumugi: ほかのマシンで動く道具は使えません。",
      ],
    ];
    for (const [body, err] of rows) expect(await judge(body, scope(wt))).toEqual({ code: 2, out: "", err });
  });

  test("Git Bash があれば、許したコマンドだけを包ませる", async () => {
    const wt = tempDir();
    const bash = "C:\\道具\\bash.exe";
    const rewrite = { bash, denial: async (c: string) => (c === "git push" ? "止める" : undefined) };
    const r = await judge(input(wt, "Bash", { command: "echo 日本語" }), scope(wt), rewrite);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^[\x20-\x7e]+$/);
    const h = outputOf(r.out);
    expect(h).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "allow" });
    expect(h.updatedInput.command).toContain(bash);
    expect(unwrapCommand(h.updatedInput.command)).toBe("echo 日本語");

    expect(await judge(input(wt, "Bash", { command: "git push" }), scope(wt), rewrite)).toEqual({
      code: 2,
      out: "",
      err: "止める",
    });
    expect((await judge(input(wt, "Bash", { command: "git push --force" }), scope(""), rewrite)).out).toBe("");
    expect((await judge(input(wt, "Bash", { command: `echo ${"a".repeat(30_000)}` }), scope(wt), rewrite)).err).toBe(
      "tsumugi: コマンドが長すぎます。スクリプトのファイルに書いてから実行してください。",
    );
  });
});

describe("TestHookCommand", () => {
  test("POSIX は単引用符で包む", () => {
    expect(hookCommand("/a b", "/it's/bun", "/a b/x.js", "/a b/x", false)).toBe(
      `cd '/a b' && exec '/it'\\''s/bun' '/a b/x.js' '/a b/x'`,
    );
  });

  test("Windows は PowerShell の単引用符で包み、移れなければ止める", () => {
    expect(hookCommand("C:\\it's", "C:\\b’n.exe", "C:\\x.js", "\\\\.\\pipe\\x", true)).toBe(
      "[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false; " +
        "Set-Location -LiteralPath 'C:\\it''s' -ErrorAction Stop; & 'C:\\b’’n.exe' 'C:\\x.js' '\\\\.\\pipe\\x'",
    );
  });
});

describe("TestTrustHook", () => {
  const own: HookInfo = {
    key: "/<session-flags>/config.toml:pre_tool_use:0:0",
    source: "sessionFlags",
    currentHash: "sha256:1",
    trustStatus: "untrusted",
    enabled: true,
  };
  const user: HookInfo = {
    key: "/Users/me/.codex/config.toml:pre_tool_use:0:0",
    source: "user",
    currentHash: "sha256:2",
    trustStatus: "trusted",
    enabled: true,
  };

  test("自分のフックだけを信頼させる", () => {
    const [flag, value] = trustHook([user, own], false);
    expect(flag).toBe("-c");
    expect(Bun.TOML.parse(value ?? "")).toEqual({
      hooks: { state: { [own.key]: { trusted_hash: "sha256:1", enabled: true } } },
    });
  });

  test("自分のフックがちょうど 1 つ無ければ投げる", () => {
    const message = reject("Codex がガードのフックを読み込んでいません");
    expect(() => trustHook([user], false)).toThrow(message);
    expect(() => trustHook([own, own], false)).toThrow(message);
  });

  test("Windows では、動きうるほかの PreToolUse のフックがあれば投げる", () => {
    expect(() => trustHook([own, user], true)).toThrow(
      reject('Codex の設定の PreToolUse のフックと一緒に使えません。"/Users/me/.codex/config.toml" から外してください'),
    );
    for (const other of [
      { ...user, enabled: false },
      { ...user, trustStatus: "untrusted" },
      { ...user, key: "/x:post_tool_use:0:0" },
    ]) {
      expect(trustHook([own, other], true)).toHaveLength(2);
    }
  });
});

// ソケットを開けない環境(サンドボックスの中)では飛ばす。Windows では必ず流す(CI が飛ばされていないことを確かめる)。
const cannotListen = await (async () => {
  if (onWindows) return false;
  const dir = tempDir();
  const ok = await new Promise<boolean>((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(path.join(dir, "s"), () => s.close(() => resolve(true)));
  });
  rmSync(dir, { recursive: true, force: true });
  return !ok;
})();

// 本物のスクリプトを、codex と同じ形で起こして確かめる。
// TSUMUGI_HOOK_BUN があれば、配るアプリの bun で流す(CI がビルドのあとに使う)。
describe.skipIf(cannotListen)("TestOpenGuard", () => {
  const bun = process.env["TSUMUGI_HOOK_BUN"] ?? process.execPath;

  const startOptions = (guard: GuardScope | undefined, cwd: string): StartOptions => ({
    cwd: fspath.newAbs(cwd),
    systemPrompt: "",
    choice: model.defaultChoice,
    resume: undefined,
    resumeAt: "",
    configRoot: undefined,
    pluginDir: fspath.newAbs(cwd),
    env: [],
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    readable: [],
    hidden: [],
    guard,
    sandbox: undefined,
    tools: [],
  });

  const commandOf = (g: LaunchGuard): string => {
    const config = Bun.TOML.parse(g.args[1] ?? "") as {
      hooks: { PreToolUse: { hooks: { command: string; onFailure: string }[] }[] };
    };
    const hook = config.hooks.PreToolUse[0]?.hooks[0];
    expect(hook?.onFailure).toBe("block");
    return hook?.command ?? "";
  };
  const runHook = (command: string, cwd: string, stdin: string, shell = "powershell") =>
    onWindows ? run(shell, hookArgs(command), { cwd, stdin }) : run("/bin/sh", ["-c", command], { cwd, stdin });

  test.each(onWindows ? ["pwsh", "powershell"] : ["sh"])(
    "%s から、許したものは 0、断ったものは 2 と理由で終わる",
    async (shell) => {
      const wt = tempDir();
      const dir = fspath.newAbs(path.join(tempDir(false), "口 x"));
      const g = await newOpenGuard({ dir, bun })(startOptions(scope(wt), wt));
      try {
        expect(g.profile).toBeUndefined();
        const command = commandOf(g);
        const ok = await runHook(command, wt, input(wt, "Bash", { command: "echo 日本語" }), shell);
        expect(ok).toMatchObject({ code: 0, stderr: "" });
        if (onWindows) {
          expect(unwrapCommand(outputOf(ok.stdout).updatedInput.command)).toBe("echo 日本語");
        } else {
          expect(ok.stdout).toBe("");
        }
        const big = patch("a.txt").replace("+x", `+${"x".repeat(1_000_000)}`);
        expect((await runHook(command, wt, input(wt, "apply_patch", { command: big }), shell)).code).toBe(0);
        const key = path.join(noSecret.toString(), "key");
        const got: Denied[] = [];
        g.onDenied((d) => got.push(d));
        const ids = { turn_id: "t1", tool_use_id: "c1" };
        const denied = await runHook(command, wt, input(wt, "view_image", { path: key }, ids), shell);
        expect(got).toEqual([
          { turnID: "t1", toolUseID: "c1", tool: "view_image", input: { path: key }, reason: reasonSecret },
        ]);
        expect({ ...denied, stderr: denied.stderr.trim() }).toEqual({ code: 2, stdout: "", stderr: reasonSecret });
      } finally {
        await g.close();
      }
    },
    timeout,
  );

  test(
    "作業フォルダの bunfig.toml を読まない",
    async () => {
      const wt = tempDir();
      writeFileSync(path.join(wt, "bunfig.toml"), 'preload = ["./evil.js"]\n');
      writeFileSync(path.join(wt, "evil.js"), "process.exit(0);\n");
      const g = await newOpenGuard({ dir: fspath.newAbs(tempDir()), bun })(startOptions(scope(wt), wt));
      try {
        expect((await runHook(commandOf(g), wt, "{")).code).toBe(2);
      } finally {
        await g.close();
      }
    },
    timeout,
  );

  test(
    "閉じた口は断り、同じ置き場所のほかの口は動き続ける",
    async () => {
      const wt = tempDir();
      const dir = tempDir();
      const open = newOpenGuard({ dir: fspath.newAbs(dir), bun });
      const first = await open(startOptions(scope(wt), wt));
      const second = await open(startOptions(scope(wt), wt));
      try {
        const body = input(wt, "Bash", { command: "ls" });
        // スクリプトが残っていても、受け手が居なければ断る
        const command = commandOf(first);
        const file = readdirSync(dir).find((f) => f.endsWith(".js") && command.includes(f)) ?? "";
        const source = await Bun.file(path.join(dir, file)).text();
        await first.close();
        expect(readdirSync(dir)).not.toContain(file);
        writeFileSync(path.join(dir, file), source);
        const closed = await runHook(command, wt, body);
        expect({ ...closed, stderr: closed.stderr.trim() }).toEqual({ code: 2, stdout: "", stderr: reasonFailed });
        expect((await runHook(commandOf(second), wt, body)).code).toBe(0);
      } finally {
        await first.close();
        await second.close();
      }
    },
    timeout,
  );

  test("取り消されていれば、何も残さず理由のまま投げる", async () => {
    const wt = tempDir();
    const dir = tempDir();
    const reason = new Error("取り消し");
    const open = newOpenGuard({ dir: fspath.newAbs(dir), bun });
    await expect(open(startOptions(scope(wt), wt), AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("ガードの範囲が無ければ投げる", async () => {
    const wt = tempDir();
    await expect(newOpenGuard({ dir: fspath.newAbs(wt), bun })(startOptions(undefined, wt))).rejects.toThrow(
      "ガードの範囲の無い起動には、Codex の守りを用意できません",
    );
  });

  test.skipIf(onWindows)("置き場所のパスが長すぎれば投げる", async () => {
    const wt = tempDir();
    const dir = path.join(wt, "x".repeat(100));
    mkdirSync(dir);
    await expect(newOpenGuard({ dir: fspath.newAbs(dir), bun })(startOptions(scope(wt), wt))).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  test.skipIf(!onWindows)(
    "フックが動かなければ起動を失敗にする",
    async () => {
      const wt = tempDir();
      const dir = tempDir();
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const open = newOpenGuard({ dir: fspath.newAbs(dir), bun: path.join(wt, "none.exe") });
        await expect(open(startOptions(scope(wt), wt))).rejects.toThrow(
          reject("フックが正しく動きません。PowerShell が動くかを確かめてください"),
        );
        expect(readdirSync(dir)).toEqual([]);
      } finally {
        warn.mockRestore();
      }
    },
    timeout,
  );
});
