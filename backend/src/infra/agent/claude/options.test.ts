import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, test } from "bun:test";
import type { StartOptions } from "../../../app/session/cli";
import * as agent from "../../../domain/agent/agent";
import * as model from "../../../domain/model/model";
import { toLower } from "../../../domain/strings";
import * as fspathtest from "../../../fspathtest/fspathtest";
import { type SdkParts, denyRules, readRule, sdkOptions } from "./options";
import { sandboxSettings } from "./sandbox";

function opts(): StartOptions {
  return {
    cwd: fspathtest.abs("/work/task/repo"),
    systemPrompt: "あなたはエージェント",
    choice: model.defaultChoice,
    resume: undefined,
    resumeAt: "",
    configRoot: undefined,
    pluginDir: fspathtest.abs("/app/claude-plugin"),
    env: [],
    permissionMode: "",
    allowedTools: [],
    disallowedTools: [],
    readable: [],
    hidden: [],
    guard: undefined,
    sandbox: undefined,
    tools: [],
  };
}

const canUseTool: CanUseTool = async () => ({ behavior: "allow" });

const sandboxEnv = { home: fspathtest.path("/Users/me"), env: {}, sockets: ["/tmp/agent.sock"] };

function parts(): SdkParts {
  return { pathToClaudeCodeExecutable: "/bin/claude", canUseTool, sandboxEnv };
}

describe("TestArgsAgent", () => {
  test("ArgsAgent", () => {
    const got = sdkOptions(opts(), parts());
    expect(got.cwd).toBe(fspathtest.path("/work/task/repo"));
    expect(got.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "あなたはエージェント",
      snapshot: false,
    });
    expect(got.plugins).toEqual([
      { type: "local", path: fspathtest.path("/app/claude-plugin"), skipMcpDiscovery: true },
    ]);
    // canUseTool を渡すと SDK が --permission-prompt-tool stdio を付ける
    expect(got.canUseTool).toBe(canUseTool);
    expect(got.pathToClaudeCodeExecutable).toBe("/bin/claude");
    // 許可モードは渡さない。settingSources も省き、claude -p と同じく全部の設定を読ませる
    for (const key of [
      "permissionMode",
      "resume",
      "model",
      "effort",
      "allowedTools",
      "disallowedTools",
      "settingSources",
      "projectConfigRoot",
    ]) {
      expect(Object.hasOwn(got, key)).toBe(false);
    }
  });
});

// 途中からの再開。セッションを分けると残した戻り先が使えなくなり、resumeDropsTurn は作業中に送った発言で断られるので、どちらも渡さない。
describe("TestArgsResumeAt", () => {
  test("戻り先を渡す", () => {
    const got = sdkOptions({ ...opts(), resume: agent.newSessionID("sess-1"), resumeAt: "a1" }, parts());
    expect(got.resume).toBe("sess-1");
    expect(got.resumeSessionAt).toBe("a1");
    expect(Object.hasOwn(got, "forkSession")).toBe(false);
    expect(Object.hasOwn(got, "resumeDropsTurn")).toBe(false);
  });
  test("再開しないか、戻り先が無ければ渡さない", () => {
    for (const o of [
      { ...opts(), resumeAt: "a1" },
      { ...opts(), resume: agent.newSessionID("sess-1") },
    ]) {
      expect(Object.hasOwn(sdkOptions(o, parts()), "resumeSessionAt")).toBe(false);
    }
  });
});

describe("TestArgsWithRestrictions", () => {
  test("ArgsWithRestrictions", () => {
    const got = sdkOptions(
      {
        ...opts(),
        resume: agent.newSessionID("sess-1"),
        choice: new model.Choice({ ai: "claude", model: model.newID("haiku"), effort: "high" }),
        permissionMode: "default",
        allowedTools: ["mcp__tsumugi__*", "Bash(git status*)"],
        disallowedTools: ["Edit", "Write"],
      },
      parts(),
    );
    expect(got.permissionMode).toBe("default");
    expect(got.allowedTools).toEqual(["mcp__tsumugi__*", "Bash(git status*)"]);
    expect(got.disallowedTools).toEqual(["Edit", "Write"]);
    expect(got.resume).toBe("sess-1");
    expect(got.model).toBe("haiku");
    expect(got.effort).toBe("high");
  });
});

describe("sdkOptions", () => {
  test("env はこのプロセスの環境変数に足す", () => {
    const got = sdkOptions({ ...opts(), env: ["WS_X=1", "PATH=/override", "B=a=b"] }, parts());
    // Windows では名前の大文字と小文字を区別しないので、元の Path などは落ち、上書きの PATH だけが残る
    const base = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !(process.platform === "win32" && toLower(k) === "path")),
    );
    expect(got.env).toEqual({ ...base, CLAUDE_CODE_ARTIFACT: "1", WS_X: "1", PATH: "/override", B: "a=b" });
  });
});

describe("sdkOptions のサンドボックス", () => {
  test("範囲が無ければ sandbox を入れない。設定は initialize で渡す", () => {
    const got = sdkOptions(opts(), parts());
    expect(Object.hasOwn(got, "sandbox")).toBe(false);
    expect(Object.hasOwn(got, "sandboxEnv")).toBe(false);
    expect(got.settingsDelivery).toBe("initialize");
  });

  test("範囲が有れば、共通の部分を足した sandbox を入れる", () => {
    const scope = {
      allowWrite: [fspathtest.abs("/r/a/.git/worktrees/lead")],
      denyWrite: [fspathtest.abs("/w/b")],
      denyRead: [],
    };
    const got = sdkOptions({ ...opts(), sandbox: scope }, parts());
    expect(got.sandbox).toEqual(sandboxSettings(scope, sandboxEnv));
    expect(got.settingsDelivery).toBe("initialize");
  });
});

describe("sdkOptions の設定の写し", () => {
  test("projectConfigRoot に入れ、サンドボックス、拒否の決まり、フック、プラグイン、再開の指定は変えない", () => {
    const base = {
      ...opts(),
      resume: agent.newSessionID("sess-1"),
      hidden: [fspathtest.abs("/s/remote")],
      sandbox: { allowWrite: [], denyWrite: [fspathtest.abs("/w/b")], denyRead: [] },
    };
    const injected: SdkParts = { ...parts(), hooks: {} };
    const got = sdkOptions({ ...base, configRoot: fspathtest.abs("/app/config-roots/a") }, injected);
    expect(got).toEqual({ ...sdkOptions(base, injected), projectConfigRoot: fspathtest.path("/app/config-roots/a") });
  });
});

describe("readRule", () => {
  test("絶対パスの読み取りの決まりにする。Windows のドライブは /c の形にする", () => {
    expect(readRule("/Users/me/Library/Application Support/x")).toBe(
      "Read(//Users/me/Library/Application Support/x/**)",
    );
    expect(readRule("C:\\Users\\me\\x")).toBe("Read(//c/Users/me/x/**)");
  });

  test("読ませるディレクトリを、渡された許可に足す", () => {
    const dir = fspathtest.abs("/att/1");
    const got = sdkOptions({ ...opts(), allowedTools: ["mcp__tsumugi__*"], readable: [dir] }, parts());
    expect(got.allowedTools).toEqual(["mcp__tsumugi__*", readRule(dir.toString())]);
  });
});

describe("sdkOptions の触らせないフォルダ", () => {
  const rules = (dir: string) => [`Read(${dir}/**)`, `Edit(${dir}/**)`];

  test("読み取りと書き換えの拒否の決まりを、渡された禁止のあとに足す。元の指定は変えない", () => {
    const hidden = fspathtest.abs("/s/a b/remote");
    const o = { ...opts(), disallowedTools: ["EnterWorktree"], hidden: [hidden] };
    const got = sdkOptions(o, parts());
    const posix = hidden.toString().replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
    expect(got.disallowedTools).toEqual(["EnterWorktree", ...rules(`/${posix.replaceAll("\\", "/")}`)]);
    expect(o.disallowedTools).toEqual(["EnterWorktree"]);
    expect(Object.hasOwn(got, "allowedTools")).toBe(false);
  });
});

describe("denyRules", () => {
  test("絶対パスは // で始め、Windows のドライブは /c の形にする", () => {
    expect(denyRules("/s/a b/remote")).toEqual(["Read(//s/a b/remote/**)", "Edit(//s/a b/remote/**)"]);
    expect(denyRules("C:\\s\\remote")).toEqual(["Read(//c/s/remote/**)", "Edit(//c/s/remote/**)"]);
  });
});
