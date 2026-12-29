import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Process, StartOptions, ToolSpec } from "../../../app/session/cli";
import * as agent from "../../../domain/agent/agent";
import * as command from "../../../domain/command/command";
import { ConflictError } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import * as model from "../../../domain/model/model";
import { remoteDir } from "../../config/config";
import { cleanup as cleanupGuard, leadScope, scope, tempDir as guardTempDir } from "../helpers.test";
import { ClaudeAdapter, findGitBash, probeOptions, windowsOptions } from "./adapter";
import { type FakeOptions, fakeSpawner } from "./fake.test";
import { guardMatcher } from "./hook";
import { readRule } from "./options";
import { drain, noPrepare, tempToolCache, removeTemps, startOpts, tempDir, waitFor } from "./testutil.test";
import { envScript } from "./toolcache";

const onWindows = process.platform === "win32";
const fakeBin = path.join(path.parse(process.cwd()).root, "tsumugi-fake", "claude");

// SDK は、道具を渡したときにアダプターが足す allowedTools の mcp__tsumugi__* が canUseTool より先に通すことを、
// 起動のたびに process.emitWarning で知らせる。決めた振る舞いで、ここでは確かめないので、その警告だけを出力に出さない。
const shadowedCode = "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED";
const emitWarning = process.emitWarning.bind(process);
let quietShadowed: Mock<typeof process.emitWarning> | undefined;
beforeEach(() => {
  quietShadowed = spyOn(process, "emitWarning").mockImplementation(((
    warning: string | Error,
    options?: { code?: string },
  ) => {
    if (typeof options === "object" && options?.code === shadowedCode) return;
    emitWarning(warning, options as never);
  }) as typeof process.emitWarning);
});

const procs: Process[] = [];
afterEach(async () => {
  quietShadowed?.mockRestore();
  for (const p of procs.splice(0)) await p.stop(1000);
  removeTemps();
  cleanupGuard();
});

// `--version` で out を書いて終わる偽の claude(テストを流している bun を shebang にしたスクリプト)。
// Windows は .exe しか起動しないので、使うテストは Windows で飛ばす。
function fakeClaude(out: string): string {
  const p = path.join(tempDir(), "claude");
  writeFileSync(p, `#!${process.execPath}\nconsole.log(${JSON.stringify(out)});\n`);
  chmodSync(p, 0o755);
  return p;
}

const conflict = (detail: string) => `いまの状態ではできません: ${detail}`;

describe("TestWindowsOptions", () => {
  test("WindowsOptions", () => {
    const sb = { allowWrite: [], denyWrite: [] };
    const orig: StartOptions = {
      ...startOpts(),
      env: ["A=1"],
      disallowedTools: ["Edit"],
      sandbox: sb,
    };
    const bash = String.raw`C:\Program Files\Git\bin\bash.exe`;
    const got = windowsOptions(orig, bash);
    // Windows ではサンドボックスを渡さない
    expect(got.sandbox).toBeUndefined();
    expect(got.env).toEqual(["A=1", `CLAUDE_CODE_GIT_BASH_PATH=${bash}`, "CLAUDE_CODE_USE_POWERSHELL_TOOL=0"]);
    expect(got.disallowedTools).toEqual(["Edit", "PowerShell"]);
    // PowerShell を重ねない
    expect(windowsOptions(got, bash).disallowedTools).toEqual(["Edit", "PowerShell"]);
    // 元の指定は変えない
    expect(orig.env).toEqual(["A=1"]);
    expect(orig.disallowedTools).toEqual(["Edit"]);
    expect(orig.sandbox).toEqual(sb);
  });
});

describe("TestPrepareRefusesOldClaude", () => {
  const refuse = (shown: string) =>
    conflict(
      `Claude Code のバージョンが古いため、エージェントを起動できません(2.1.327 以降が必要です。現在は ${shown})。claude update で更新してください。`,
    );
  const agentOpts = (): StartOptions => {
    const wt = tempDir();
    return { ...startOpts(wt), guard: scope(wt) };
  };

  for (const [name, out, shown] of [
    ["古い版", "2.1.326 (Claude Code)", "2.1.326"],
    ["読めない版", "garbage", "不明"],
  ] as const) {
    test.skipIf(onWindows)(name, async () => {
      const err = await new ClaudeAdapter(fakeClaude(out)).prepare(agentOpts()).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe(refuse(shown));
    });
  }

  test("claude が無いときは、版が古いではなく実行できない旨を言う", async () => {
    const bin = path.join(tempDir(), "claude-missing");
    const err = await new ClaudeAdapter(bin).prepare(agentOpts()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toStartWith(
      conflict(`Claude Code（claude）を実行できません。インストールと PATH を確認してください: ${bin} --version: `),
    );
  });
});

describe("TestPrepareSkipsChecksWithoutGuardProbe", () => {
  test("範囲が無ければ版を確かめない", async () => {
    // 一覧を取るためだけの起動などにはガードの範囲が無く、版を確かめない(claude が無くても通る)
    const a = new ClaudeAdapter(path.join(tempDir(), "claude-missing"));
    const got = await a.prepare({ ...startOpts(), env: ["WS_ROLE=orchestrator"] });
    expect(got.disallowedTools).not.toContain("EnterWorktree");
  });
});

describe("エージェントとリードの worktree の道具", () => {
  test.skipIf(onWindows)("リードにも EnterWorktree と ExitWorktree を禁じる", async () => {
    const dir = guardTempDir();
    const a = new ClaudeAdapter(fakeClaude("2.1.358 (Claude Code)"));
    const got = await a.prepare({
      ...startOpts(dir),
      guard: leadScope(dir, { own: [], agents: [] }),
    });
    expect([...got.disallowedTools].sort()).toEqual(["EnterWorktree", "ExitWorktree"]);
  });

  test.skipIf(onWindows)("エージェントには EnterWorktree と ExitWorktree を禁じ、重ねない", async () => {
    const wt = tempDir();
    const a = new ClaudeAdapter(fakeClaude("2.1.358 (Claude Code)"));
    const o: StartOptions = { ...startOpts(wt), disallowedTools: ["Edit"], guard: scope(wt) };
    const got = await a.prepare(o);
    const want = ["Edit", "EnterWorktree", "ExitWorktree", ...(onWindows ? ["PowerShell"] : [])];
    expect([...got.disallowedTools].sort()).toEqual(want.sort());
    expect([...(await a.prepare(got)).disallowedTools].sort()).toEqual(want.sort());
    expect(o.disallowedTools).toEqual(["Edit"]);
  });
});

describe("TestFindGitBash", () => {
  // 探し方は path.win32 の文字列の操作だけなので、どの OS でも流す
  const programFiles = String.raw`C:\Program Files\Git\bin\bash.exe`;
  const programX86 = String.raw`C:\Program Files (x86)\Git\bin\bash.exe`;
  const custom = String.raw`D:\tools\git\bin\bash.exe`;
  const fromPath = String.raw`D:\apps\git\bin\bash.exe`;
  const rows: [name: string, env: string, git: string, exists: string[], want: string][] = [
    ["環境変数", custom, String.raw`D:\apps\git\cmd\git.exe`, [custom, programFiles, fromPath], custom],
    [
      "環境変数が git-bash.exe なら使わない",
      String.raw`D:\tools\git\git-bash.exe`,
      "",
      [String.raw`D:\tools\git\git-bash.exe`, programFiles],
      programFiles,
    ],
    ["環境変数のファイルが無ければ使わない", custom, "", [programFiles], programFiles],
    ["既定の場所", "", String.raw`D:\apps\git\cmd\git.exe`, [programFiles, programX86, fromPath], programFiles],
    ["既定の 2 つ目", "", String.raw`D:\apps\git\cmd\git.exe`, [programX86, fromPath], programX86],
    ["PATH の git", "", String.raw`D:\apps\git\cmd\git.exe`, [fromPath], fromPath],
    ["PATH の git が mingw64 の下", "", String.raw`D:\apps\git\mingw64\bin\git.exe`, [fromPath], fromPath],
    [
      "node_modules の下の git は使わない",
      "",
      String.raw`D:\w\node_modules\git\cmd\git.exe`,
      [String.raw`D:\w\node_modules\git\bin\bash.exe`],
      "",
    ],
    ["どこにも無い", "", String.raw`D:\apps\git\cmd\git.exe`, [], ""],
    ["git も無い", "", "", [], ""],
  ];
  for (const [name, env, git, exists, want] of rows) {
    test(name, () => {
      const getenv = (k: string) => (k === "CLAUDE_CODE_GIT_BASH_PATH" ? env : "");
      const lookPath = () => {
        if (git === "") throw new Error("executable file not found in %PATH%");
        return git;
      };
      const has = (p: string) => exists.some((e) => e.toLowerCase() === p.toLowerCase());
      if (want === "") {
        let err: unknown;
        try {
          findGitBash(getenv, lookPath, has);
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(ConflictError);
        expect((err as Error).message).toBe(
          conflict(
            "Git Bash が見つからないため、エージェントを起動できません。Git for Windows をインストールするか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe のパスを設定して、tsumugi を再起動してください。Scoop で入れた Git なら、パスは %USERPROFILE%\\scoop\\apps\\git\\current\\bin\\bash.exe です。",
          ),
        );
        return;
      }
      expect(findGitBash(getenv, lookPath, has)).toBe(want);
    });
  }
});

// --- 起動の配線 ---

async function startFake(fake: FakeOptions, o: StartOptions) {
  const f = fakeSpawner(fake);
  const p = await new ClaudeAdapter(fakeBin, f.spawn).start(o);
  procs.push(p);
  await waitFor(() => f.procs.length > 0, 5000);
  const init = await f
    .last()
    .waitLine(
      (l) => l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "initialize",
    );
  return { p, f, init: init["request"] as Record<string, unknown> };
}

const echoTool: ToolSpec = {
  name: "ws_ls",
  description: "一覧",
  input: {},
  handle: async () => ({ text: "ok", isError: false }),
};

// SDK が断ったあと、Windows の SDK は stdin を閉じてから 5 秒待って claude を SIGKILL で止める(POSIX はすぐ SIGTERM)。
// bun の既定の 5 秒では足りないので、Windows では長く待つ。
const refusedTimeout = onWindows ? 15_000 : 5_000;

// エージェントの initialize に載るフック。それぞれ、役割の範囲のものと、読ませない場所のもの(全部の道具に掛ける)。
//スキルの ! のシェル(PreSkillShellCommand)には matcher を付けない。
const agentHooks = {
  PreToolUse: [
    { matcher: guardMatcher, hookCallbackIds: ["hook_0"], onFailure: "block" },
    { hookCallbackIds: ["hook_1"], onFailure: "block" },
  ],
  PreSkillShellCommand: [
    { hookCallbackIds: ["hook_2"], onFailure: "block" },
    { hookCallbackIds: ["hook_3"], onFailure: "block" },
  ],
};

// リモート接続の鍵の置き場所を読ませない決まり。
const secretRule = readRule(remoteDir());

describe("ガードのフックと道具の配線", () => {
  test("エージェント(範囲が有る)には PreToolUse と PreSkillShellCommand のガードを onFailure: block で付ける", async () => {
    const wt = guardTempDir();
    const { init } = await startFake({}, { ...startOpts(wt), guard: scope(wt) });
    expect(init["hooks"]).toEqual(agentHooks);
  });

  test("再開するときも、エージェントには PreToolUse のガードを付ける", async () => {
    const wt = guardTempDir();
    const { init } = await startFake({}, { ...startOpts(wt), resume: agent.newSessionID("sess-1"), guard: scope(wt) });
    expect(init["hooks"]).toEqual(agentHooks);
  });

  test("ふつうの起動ではフックを止めない(disableAllHooks は一覧を取るときだけ)", async () => {
    const wt = guardTempDir();
    const { f, init } = await startFake({}, { ...startOpts(wt), guard: scope(wt) });
    const args = f.last().spawnOptions.args;
    expect(args).not.toContain("--settings");
    expect(args.join(" ")).not.toContain("disableAllHooks");
    expect(JSON.stringify(init)).not.toContain("disableAllHooks");
  });

  test(
    "SDK が initialize で断ると、その理由を error に 1 回だけ出して流れを閉じる",
    async () => {
      // ガードを onFailure: block で付けたのに、CLI が応じない(古い claude など)。
      // stdin が閉じても居座らせ、SDK の kill(SIGTERM)で終わらせる(シグナルで終わる場合)
      const wt = guardTempDir();
      const { p, f } = await startFake(
        { initialize: { hook_on_failure_supported: false }, exitOnEof: false },
        { ...startOpts(wt), guard: scope(wt) },
      );
      const evs = await drain(p);
      const errs = evs.filter((ev) => ev.kind === "error");
      expect(errs.length).toBe(1);
      expect(errs[0]?.text).toContain("does not honor onFailure");
      // Windows の SDK は SIGTERM を送らず、5 秒待ってから SIGKILL で止める
      expect(f.last().signalCode).toBe(onWindows ? "SIGKILL" : "SIGTERM");
    },
    refusedTimeout,
  );

  test(
    "SDK が断ったあと、SIGTERM を受けた claude が 143 で終わっても、理由を error に出す",
    async () => {
      const wt = guardTempDir();
      const { p, f } = await startFake(
        { initialize: { hook_on_failure_supported: false }, exitOnEof: false, exitCodeOnKill: 143 },
        { ...startOpts(wt), guard: scope(wt) },
      );
      const evs = await drain(p);
      const errs = evs.filter((ev) => ev.kind === "error");
      expect(errs.length).toBe(1);
      expect(errs[0]?.text).toContain("does not honor onFailure");
      expect(f.last().exitCode).toBe(143);
    },
    refusedTimeout,
  );

  test("prepare を通らずに start しても、エージェントには EnterWorktree と ExitWorktree を禁じる", async () => {
    const wt = guardTempDir();
    const o: StartOptions = { ...startOpts(wt), disallowedTools: ["Edit"], guard: scope(wt) };
    const { f } = await startFake({}, o);
    const args = f.last().spawnOptions.args;
    // SDK は --disallowedTools=<, でつないだ名前> の形で渡す
    const arg = args.find((a) => a.startsWith("--disallowedTools="));
    expect(arg?.slice("--disallowedTools=".length).split(",")).toEqual([
      "Edit",
      "EnterWorktree",
      "ExitWorktree",
      secretRule,
    ]);
    expect(o.disallowedTools).toEqual(["Edit"]);
  });

  test("リードにもエージェントと同じフックを付け、EnterWorktree と ExitWorktree を禁じる", async () => {
    const dir = guardTempDir();
    const o: StartOptions = { ...startOpts(dir), guard: leadScope(dir, { own: [], agents: [] }) };
    const { f, init } = await startFake({}, o);
    expect(init["hooks"]).toEqual(agentHooks);
    const arg = f.last().spawnOptions.args.find((a) => a.startsWith("--disallowedTools="));
    expect(arg?.slice("--disallowedTools=".length).split(",")).toEqual(["EnterWorktree", "ExitWorktree", secretRule]);
  });

  test("読ませない場所が分からなければ起動しない", async () => {
    const f = fakeSpawner({});
    const err = new Error("ホームディレクトリが分かりません");
    const a = new ClaudeAdapter(fakeBin, f.spawn, "ssh", () => {
      throw err;
    });
    await expect(a.start(startOpts())).rejects.toBe(err);
  });

  test("範囲が無ければフックを付けない", async () => {
    const { init } = await startFake({}, startOpts());
    expect((init["hooks"] as Record<string, unknown> | undefined)?.["PreToolUse"]).toBeUndefined();
  });

  test("道具があれば in-process の MCP サーバー tsumugi を渡し、無ければ渡さない", async () => {
    const withTools = await startFake({}, { ...startOpts(), tools: [echoTool] });
    expect(withTools.init["sdkMcpServers"]).toEqual(["tsumugi"]);
    const without = await startFake({}, startOpts());
    expect(without.init["sdkMcpServers"]).toBeUndefined();
  });

  test("道具を渡すと --allowedTools に mcp__tsumugi__* を足し、渡さなければ足さない", async () => {
    const allowed = (args: string[]) =>
      args
        .find((a) => a.startsWith("--allowedTools="))
        ?.slice("--allowedTools=".length)
        .split(",");
    const o: StartOptions = { ...startOpts(), allowedTools: ["Bash(git status *)"], tools: [echoTool] };
    const withTools = await startFake({}, o);
    expect(allowed(withTools.f.last().spawnOptions.args)).toEqual(["Bash(git status *)", "mcp__tsumugi__*"]);
    // 元の指定は変えない
    expect(o.allowedTools).toEqual(["Bash(git status *)"]);
    // すでに入っていれば重ねない
    const dup = await startFake({}, { ...startOpts(), allowedTools: ["mcp__tsumugi__*"], tools: [echoTool] });
    expect(allowed(dup.f.last().spawnOptions.args)).toEqual(["mcp__tsumugi__*"]);
    const without = await startFake({}, startOpts());
    expect(allowed(without.f.last().spawnOptions.args)).toBeUndefined();
    const onlyAllowed = await startFake({}, { ...startOpts(), allowedTools: ["Bash(git status *)"] });
    expect(allowed(onlyAllowed.f.last().spawnOptions.args)).toEqual(["Bash(git status *)"]);
  });

  test("CLI から MCP サーバー tsumugi の道具の一覧を引ける(CLI からは mcp__tsumugi__ws_ls に見える)", async () => {
    const { f } = await startFake({}, { ...startOpts(), tools: [echoTool] });
    const fp = f.last();
    await fp.mcpMessage("tsumugi", {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "0" } },
    });
    const list = await fp.mcpMessage("tsumugi", { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect((list["result"] as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(["ws_ls"]);
  });

  test.skipIf(onWindows)("env は名前を重ねずに、このプロセスの環境変数に足す", async () => {
    const { f } = await startFake({}, { ...startOpts(), env: ["TSUMUGI_FAKE=env-ok", "PATH=/tsumugi/bin"] });
    const env = f.last().spawnOptions.env;
    expect(env["TSUMUGI_FAKE"]).toBe("env-ok");
    expect(env["PATH"]).toBe("/tsumugi/bin");
    expect(env["HOME"]).toBe(process.env["HOME"]);
  });
});

// --- 一覧を取るためだけの起動 ---

describe("TestProbeArgs", () => {
  test("ProbeArgs", () => {
    const o = startOpts();
    const spawn = () => {
      throw new Error("起動しない");
    };
    const got = probeOptions(o, { pathToClaudeCodeExecutable: fakeBin, spawnClaudeCodeProcess: spawn });
    expect(got.cwd).toBe(o.cwd.toString());
    expect(got.settings).toEqual({ disableAllHooks: true });
    expect(got.strictMcpConfig).toBe(true);
    expect(got.persistSession).toBe(false);
    expect(got.plugins).toEqual([{ type: "local", path: o.pluginDir.toString(), skipMcpDiscovery: true }]);
    expect(got.env?.["ENABLE_CLAUDEAI_MCP_SERVERS"]).toBe("false");
    expect(got.pathToClaudeCodeExecutable).toBe(fakeBin);
    expect(got.spawnClaudeCodeProcess).toBe(spawn);
    // フックも道具も許可確認も付けない
    for (const key of ["hooks", "mcpServers", "canUseTool", "resume", "permissionMode"]) {
      expect(Object.hasOwn(got, key)).toBe(false);
    }
  });
});

describe("TestProbeCommands", () => {
  test("ProbeCommands", async () => {
    const f = fakeSpawner({ initialize: { models: [{ value: "opus", displayName: "Opus", description: "" }] } });
    const got = await new ClaudeAdapter(fakeBin, f.spawn).catalog(startOpts());
    if (got === undefined) throw new Error("一覧を取れない");
    expect(got).toEqual({
      models: [new model.Model({ id: model.newID("opus"), name: "Opus", efforts: [] })],
      commands: [
        new command.Command({
          name: "compact",
          description: "Clear conversation history but keep a summary in context",
          argumentHint: "<optional custom summarization instructions>",
        }),
        new command.Command({ name: "review-skill", description: "Review the current change", argumentHint: "" }),
        new command.Command({ name: "tsumugi:agent-rules", description: "エージェントの進め方", argumentHint: "" }),
      ],
    });
    const so: SpawnOptions = f.last().spawnOptions;
    expect(so.env["ENABLE_CLAUDEAI_MCP_SERVERS"]).toBe("false");
    expect(so.args).toContain("--no-session-persistence");
    expect(so.args).toContain("--strict-mcp-config");
    expect(so.args).toContain("--settings");
    // 取ったあとは止める(stdin を閉じれば偽のプロセスは終わる)
    expect(await waitFor(() => f.last().exitCode !== null, 5000)).toBe(true);
  });
});

describe("TestProbeCommandsFailsWithoutResponse", () => {
  test("ProbeCommandsFailsWithoutResponse", async () => {
    const f = fakeSpawner({ answerInitialize: false });
    const spawn = (o: SpawnOptions) => {
      const p = f.spawn(o);
      setTimeout(() => p.exit(0), 20);
      return p;
    };
    // 取れなかったことはログに残す(出力には出さない)
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await new ClaudeAdapter(fakeBin, spawn).catalog(startOpts())).toBeUndefined();
      expect(warn).toHaveBeenCalledWith("使えるコマンドの一覧を取れませんでした", expect.anything());
    } finally {
      warn.mockRestore();
    }
  });
});

describe("TestProbeCommandsStopsAtDeadline", () => {
  test("ProbeCommandsStopsAtDeadline", async () => {
    // 返事をせずに居座る CLI
    const f = fakeSpawner({ answerInitialize: false, exitOnEof: false });
    const start = Date.now();
    const signal = AbortSignal.timeout(200);
    const err = await new ClaudeAdapter(fakeBin, f.spawn).catalog(startOpts(), signal).catch((e: unknown) => e);
    // 呼び出し元の取り消しは包まずに signal.reason で投げる
    expect(err).toBe(signal.reason);
    expect(Date.now() - start).toBeLessThan(5000);
    // 居座った CLI は止める
    expect(f.last().killed).toBe(true);
  });
});

describe("TestProbePlanUsage", () => {
  test("使用率を取るためだけに起動した claude で取り、取ったら止める", async () => {
    const response = {
      session: {
        total_cost_usd: 0,
        total_api_duration_ms: 0,
        total_duration_ms: 0,
        total_lines_added: 0,
        total_lines_removed: 0,
        model_usage: {},
      },
      subscription_type: null,
      behaviors: null,
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 42, resets_at: null }, seven_day: { utilization: 63, resets_at: null } },
    };
    const f = fakeSpawner({ controls: { get_usage: { response } } });
    const got = await new ClaudeAdapter(fakeBin, f.spawn).planUsage(startOpts());
    expect(got).toBeDefined();
    expect(got?.fiveHour?.percent).toBe(42);
    expect(got?.weekly?.percent).toBe(63);
    // 一覧を取るときと同じく、フックも MCP サーバーも読まず、セッションも残さない
    const so: SpawnOptions = f.last().spawnOptions;
    expect(so.args).toContain("--no-session-persistence");
    expect(so.args).toContain("--strict-mcp-config");
    // 会話は始めない(user の行を送らない)
    expect(f.last().received.some((l) => l["type"] === "user")).toBe(false);
    expect(await waitFor(() => f.last().exitCode !== null, 5000)).toBe(true);
  });

  test("問い合わせの途中に取り消されたら、claude を止めてから signal.reason で投げる", async () => {
    // 使用率の問い合わせに答えずに居座る CLI
    const f = fakeSpawner({ controls: { get_usage: { silent: true } }, exitOnEof: false });
    const ctrl = new AbortController();
    const asking = new ClaudeAdapter(fakeBin, f.spawn).planUsage(startOpts(), ctrl.signal).catch((e: unknown) => e);
    await waitFor(() => f.procs.length > 0, 5000);
    await f
      .last()
      .waitLine(
        (l) => l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "get_usage",
      );
    const start = Date.now();
    // 止められた問い合わせが失敗したことは、戻ったあとでログに残る(出力には出さない)
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      ctrl.abort(new Error("取り消し"));
      expect(await asking).toBe(ctrl.signal.reason);
      // 問い合わせの上限(5 秒)を待たずに戻り、戻ったときには止まっている
      // 取り消しですぐ kill するので、止めるのを待つ上限(2 秒)より早く戻る
      expect(Date.now() - start).toBeLessThan(1000);
      expect(f.last().killed).toBe(true);
      expect(await waitFor(() => warn.mock.calls.length > 0, 5000)).toBe(true);
      expect(warn).toHaveBeenCalledWith(
        "claude への問い合わせに失敗しました",
        expect.objectContaining({ what: "使用率" }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("initialize の返事が無いまま終われば、投げずに undefined", async () => {
    const f = fakeSpawner({ answerInitialize: false });
    const spawn = (o: SpawnOptions) => {
      const p = f.spawn(o);
      setTimeout(() => p.exit(0), 20);
      return p;
    };
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await new ClaudeAdapter(fakeBin, spawn).planUsage(startOpts())).toBeUndefined();
      expect(warn).toHaveBeenCalledWith("使用率を取れませんでした", { err: "claude が返事をせずに終わりました" });
    } finally {
      warn.mockRestore();
    }
  });

  test("claude を起動できなければ、投げずに undefined", async () => {
    const f = fakeSpawner();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await new ClaudeAdapter("tsumugi-no-such-claude", f.spawn).planUsage(startOpts())).toBeUndefined();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

// --- サンドボックス ---

describe("サンドボックスの配線", () => {
  const sockEnv = "SSH_AUTH_SOCK";
  const prevSock = process.env[sockEnv];
  let warn: Mock<typeof console.warn> | undefined;
  beforeEach(() => {
    process.env[sockEnv] = "/tmp/tsumugi-auth.sock";
    warn = spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    if (prevSock === undefined) delete process.env[sockEnv];
    else process.env[sockEnv] = prevSock;
    warn?.mockRestore();
  });

  // `-G github.com` で out を書き、呼ばれるたびに calls へ 1 行足して code で終わる偽の ssh。
  function fakeSsh(out: string, code = 0): { bin: string; calls: () => number } {
    const dir = tempDir();
    const bin = path.join(dir, "ssh");
    const log = path.join(dir, "calls");
    writeFileSync(
      bin,
      `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");
process.stdout.write(${JSON.stringify(out)});
process.exit(${code});
`,
    );
    chmodSync(bin, 0o755);
    const calls = () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter((l) => l !== "").length
        : 0;
    return { bin, calls };
  }

  const sandboxed = (): StartOptions => ({
    ...startOpts(),
    sandbox: { allowWrite: [], denyWrite: [] },
  });

  async function startWith(ssh: string, o: StartOptions, toolCache = tempToolCache) {
    const f = fakeSpawner({});
    const a = new ClaudeAdapter(fakeBin, f.spawn, ssh, undefined, noPrepare, toolCache);
    const p = await a.start(o);
    procs.push(p);
    await waitFor(() => f.procs.length > 0, 5000);
    const init = await f
      .last()
      .waitLine(
        (l) => l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "initialize",
      );
    return { a, f, init: init["request"] as Record<string, unknown> };
  }

  const sandboxOf = (init: Record<string, unknown>) =>
    (
      init["settings"] as
        | {
            sandbox?: {
              network?: { allowUnixSockets?: string[] };
              filesystem?: { allowWrite?: string[]; denyWrite?: string[]; denyRead?: string[] };
            };
          }
        | undefined
    )?.sandbox;

  test.skipIf(onWindows)("SSH_AUTH_SOCK と ssh -G の identityagent を、重ねずに許すソケットにする", async () => {
    const ssh = fakeSsh("host github.com\nidentityagent /tmp/tsumugi-auth.sock\nidentityagent /tmp/tsumugi-1p.sock\n");
    const wt = tempDir();
    const o: StartOptions = {
      ...startOpts(wt),
      sandbox: { allowWrite: [fspath.newAbs(wt)], denyWrite: [fspath.newAbs(path.join(wt, "x"))] },
    };
    const { f, init } = await startWith(ssh.bin, o);
    const sb = sandboxOf(init);
    expect(sb?.network?.allowUnixSockets).toEqual(["/tmp/tsumugi-auth.sock", "/tmp/tsumugi-1p.sock"]);
    // 範囲はキャッシュのあとに続く
    expect(sb?.filesystem?.allowWrite?.at(-1)).toBe(wt);
    expect(sb?.filesystem?.denyWrite).toEqual([path.join(wt, "x"), remoteDir()]);
    expect(sb?.filesystem?.denyRead).toEqual([remoteDir()]);
    // 設定はコマンドラインに載せない
    expect(f.last().spawnOptions.args).not.toContain("--settings");
    expect(warn).not.toHaveBeenCalled();
  });

  // WSL の中では、自分のものに加えて、Windows 側の鍵の置き場所も塞ぐ
  test.skipIf(onWindows)(
    "読ませない場所が 2 つあれば、拒否の決まりとサンドボックスの両方で、どちらも塞ぐ",
    async () => {
      const secrets = [remoteDir(), "/mnt/c/Users/me/AppData/Roaming/dev.kukv.tsumugi/remote"];
      const f = fakeSpawner({});
      const ssh = fakeSsh("");
      procs.push(
        await new ClaudeAdapter(fakeBin, f.spawn, ssh.bin, () => secrets, noPrepare, tempToolCache).start(sandboxed()),
      );
      await waitFor(() => f.procs.length > 0, 5000);
      const init = await f
        .last()
        .waitLine(
          (l) => l["type"] === "control_request" && (l["request"] as { subtype?: unknown })["subtype"] === "initialize",
        );
      const fs = sandboxOf(init["request"] as Record<string, unknown>)?.filesystem;
      expect(fs?.denyRead).toEqual(secrets);
      expect(fs?.denyWrite).toEqual(secrets);
      const denied = f.last().spawnOptions.args.find((a) => a.startsWith("--disallowedTools="));
      for (const s of secrets) expect(denied).toContain(readRule(s));
    },
  );

  test.skipIf(onWindows)("ssh -G を流すのは最初の start の 1 回だけ", async () => {
    const ssh = fakeSsh("identityagent /tmp/tsumugi-1p.sock\n");
    const f = fakeSpawner({});
    const a = new ClaudeAdapter(fakeBin, f.spawn, ssh.bin, undefined, noPrepare, tempToolCache);
    for (let i = 0; i < 2; i++) procs.push(await a.start(sandboxed()));
    expect(ssh.calls()).toBe(1);
  });

  test.skipIf(onWindows)("範囲が無ければ ssh -G を流さず、sandbox も渡さない", async () => {
    const ssh = fakeSsh("identityagent /tmp/tsumugi-1p.sock\n");
    const { init } = await startWith(ssh.bin, startOpts());
    expect(sandboxOf(init)).toBeUndefined();
    expect(ssh.calls()).toBe(0);
  });

  test("サンドボックスの支度ができなければ、claude を起動しない。掛けないときは支度をしない", async () => {
    const f = fakeSpawner({});
    const err = new ConflictError("bubblewrap が見つかりません");
    const prepare = () => Promise.reject(err);
    const a = new ClaudeAdapter(
      fakeBin,
      f.spawn,
      path.join(tempDir(), "ssh-missing"),
      undefined,
      prepare,
      tempToolCache,
    );
    await expect(a.start(sandboxed())).rejects.toBe(err);
    procs.push(await a.start(startOpts()));
  });

  test.skipIf(onWindows)("書けるキャッシュは専用のものだけにし、そこへ向けるファイルを claude に渡す", async () => {
    const t = tempToolCache();
    const o = { ...sandboxed(), env: ["CLAUDE_ENV_FILE=/u/env.sh", "npm_config_cache=/u/npm"] };
    const { f, init } = await startWith(path.join(tempDir(), "ssh-missing"), o, () => t);
    expect(sandboxOf(init)?.filesystem?.allowWrite).toEqual([t.dir]);
    // 道具の置き場の変数そのものは渡さない(フックと MCP サーバーにも渡るため)
    const { env } = f.last().spawnOptions;
    expect(env["CLAUDE_ENV_FILE"]).toBe(t.envFile);
    expect(env["npm_config_cache"]).toBe("/u/npm");
    expect(readFileSync(t.envFile, "utf8")).toBe(envScript(t.dir, "/u/env.sh"));
  });

  test("範囲が無ければ、専用のキャッシュを用意せず、利用者のファイルをそのまま渡す", async () => {
    const t = tempToolCache();
    const o = { ...startOpts(), env: ["CLAUDE_ENV_FILE=/u/env.sh"] };
    const { f } = await startWith(path.join(tempDir(), "ssh-missing"), o, () => t);
    expect(f.last().spawnOptions.env["CLAUDE_ENV_FILE"]).toBe("/u/env.sh");
    expect(existsSync(t.envFile)).toBe(false);
  });

  test("ssh が無ければ SSH_AUTH_SOCK だけで起動する", async () => {
    const { init } = await startWith(path.join(tempDir(), "ssh-missing"), sandboxed());
    expect(sandboxOf(init)?.network?.allowUnixSockets).toEqual(["/tmp/tsumugi-auth.sock"]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test.skipIf(onWindows)("ssh -G が 0 でない終了コードなら SSH_AUTH_SOCK だけで起動する", async () => {
    const ssh = fakeSsh("identityagent /tmp/tsumugi-1p.sock\n", 255);
    const { init } = await startWith(ssh.bin, sandboxed());
    expect(sandboxOf(init)?.network?.allowUnixSockets).toEqual(["/tmp/tsumugi-auth.sock"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn?.mock.calls[0]?.[0]).toBe(
      "SSH のエージェントのソケットを調べられませんでした。SSH_AUTH_SOCK のものだけを許します",
    );
  });

  // 送り直しは、起動のときにサンドボックスを掛けたプロセスにだけ効かせる(Windows と、off で起動したリード)
  for (const [name, o] of [
    ["Windows の指定を通した", windowsOptions(sandboxed(), String.raw`C:\Program Files\Git\bin\bash.exe`)],
    ["範囲なしで起動した", startOpts()],
  ] as const) {
    test(`${name}プロセスには、送り直しを送らない`, async () => {
      const { f } = await startWith(path.join(tempDir(), "ssh-missing"), o);
      const p = procs.at(-1);
      if (p === undefined) throw new Error("起動していません");
      await p.applySandbox({ allowWrite: [fspath.newAbs(tempDir())], denyWrite: [] });
      // 送っていれば、答えを待って返るので、もう届いている
      const sent = f
        .last()
        .received.filter(
          (l) =>
            l["type"] === "control_request" &&
            (l["request"] as { subtype?: unknown })["subtype"] === "apply_flag_settings",
        );
      expect(sent).toEqual([]);
    });
  }
});
