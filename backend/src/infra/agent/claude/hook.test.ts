import type { HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import * as fspath from "../../../domain/fspath/fspath";
import type { GuardScope } from "../../../domain/guard/guard";
import {
  cannotSymlink,
  cleanup,
  leadScope,
  mustGit,
  newDetachedWorktree,
  noGit,
  scope,
  symlink,
  tempDir,
  timeout,
} from "../helpers.test";
import { guardHooks, guardMatcher, preSkillShellCommandHook, preToolUseHook, type Secrets } from "./hook";

afterEach(cleanup);

const noSecrets: Secrets = { paths: [], home: "" };

// PreToolUse のフックの入力。
function pre(toolName: string, toolInput: unknown, cwd: string): HookInput {
  return {
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "toolu_1",
    cwd,
    session_id: "s",
    transcript_path: "",
  };
}

// フックを呼んで、返した値を返す。
function call(s: GuardScope, input: HookInput): Promise<HookJSONOutput> {
  return preToolUseHook(s)(input, "toolu_1", { signal: new AbortController().signal });
}

function deny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  };
}

// 拒否かを見る(permissionDecision が deny か)。
function isDeny(out: HookJSONOutput): boolean {
  return "hookSpecificOutput" in out && out.hookSpecificOutput?.hookEventName === "PreToolUse"
    ? out.hookSpecificOutput.permissionDecision === "deny"
    : false;
}

describe("TestRunWritesDenyJSON", () => {
  const bash = (cmd: string, wt: string) => pre("Bash", { command: cmd }, wt);
  const write = (p: string, wt: string) => pre("Write", { file_path: p }, wt);

  test("拒否", async () => {
    const wt = tempDir();
    expect(await call(scope(wt), bash("git switch main", wt))).toEqual(
      deny("tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"),
    );
  });

  test("PowerShell の道具は拒否", async () => {
    const wt = tempDir();
    expect(await call(scope(wt), pre("PowerShell", { command: "Get-ChildItem" }, wt))).toEqual(
      deny("tsumugi: PowerShell のツールは使えません。Bash を使ってください。"),
    );
  });

  test("許可は何も書かない", async () => {
    // allow を返すと利用者の権限設定を飛ばしてしまうので、何も決めない {} を返す
    const wt = tempDir();
    expect(await call(scope(wt), bash("git status", wt))).toEqual({});
  });

  test("範囲が無ければフックを付けない", () => {
    expect(guardHooks(undefined, noSecrets)).toEqual({});
  });

  test("壊れた入力は拒否する", async () => {
    // 読めない入力は拒否に倒す(Review Focus 2)
    const wt = tempDir();
    expect(await call(scope(wt), pre("Bash", "{not json", wt))).toEqual(deny("tsumugi: ツールの入力が読めません。"));
  });

  test("WS_WORKTREE が空なら拒否", async () => {
    const wt = tempDir();
    expect(await call(scope(""), bash("git status", wt))).toEqual(deny("tsumugi: 担当の worktree が分かりません。"));
  });

  test.skipIf(cannotSymlink)("外を指す切れたリンクへの Write は拒否", async () => {
    const wt = tempDir();
    const outside = tempDir();
    symlink(path.join(outside, "missing.txt"), path.join(wt, "dangling-out"));
    expect(isDeny(await call(scope(wt), write(path.join(wt, "dangling-out"), wt)))).toBe(true);
  });

  test.skipIf(cannotSymlink)("中を指す切れたリンクへの Write は許可", async () => {
    const wt = tempDir();
    symlink(path.join(wt, "new", "x.txt"), path.join(wt, "dangling-in"));
    expect(await call(scope(wt), write(path.join(wt, "dangling-in"), wt))).toEqual({});
  });

  test("パスの無い Edit は拒否", async () => {
    const wt = tempDir();
    expect(await call(scope(wt), pre("Edit", {}, wt))).toEqual(deny("tsumugi: 編集するファイルのパスが分かりません。"));
  });

  test.skipIf(cannotSymlink)("worktree 内の外向きシンボリックリンク越しの Write は拒否", async () => {
    const wt = tempDir();
    const outside = tempDir();
    symlink(outside, path.join(wt, "link"), "dir");
    expect(isDeny(await call(scope(wt), write(wt + "/link/x.txt", wt)))).toBe(true);
  });
});

describe("TestRunDeniesSiblingWorktree", () => {
  function setup(): { taskDir: string; wt: string; input: HookInput } {
    const taskDir = tempDir();
    const wt = path.join(taskDir, "aurora");
    mkdirSync(wt);
    return { taskDir, wt, input: pre("Bash", { command: `cat ${taskDir}/warden-tf/main.tf` }, wt) };
  }

  test("WS_TASK_DIR があれば拒否", async () => {
    const { taskDir, wt, input } = setup();
    expect(await call(scope(wt, taskDir), input)).toEqual(
      deny("tsumugi: 同じタスクのほかの worktree には触れません。"),
    );
  });

  // taskDir が壊れた値のときの拒否は確かめない: taskDir は fspath.Abs で、壊れた値を作れない(newAbs が投げる)

  test("WS_TASK_DIR が無ければ判定しない", async () => {
    const { wt, input } = setup();
    expect(await call(scope(wt), input)).toEqual({});
  });
});

describe("TestRunDeniesEditWithoutBranch", () => {
  test.skipIf(noGit)(
    "RunDeniesEditWithoutBranch",
    async () => {
      const wt = await newDetachedWorktree();
      const input = pre("Edit", { file_path: wt.toString() + "/a.txt" }, wt.toString());
      expect(
        await call({ kind: "agent", worktree: wt, taskDir: fspath.zeroAbs, approved: async () => true }, input),
      ).toEqual(
        deny(
          "tsumugi: まだブランチがありません。変更の内容に合う名前を付けて ws_branch を呼び、ブランチを切ってからやり直してください。",
        ),
      );
      await mustGit(wt.toString(), "switch", "-c", "x");
      // ブランチを切ったあとは何も書かない
      expect(
        await call({ kind: "agent", worktree: wt, taskDir: fspath.zeroAbs, approved: async () => true }, input),
      ).toEqual({});
    },
    timeout,
  );
});

// リードにもフックを付ける。範囲(リードの worktree とエージェントの worktree)は呼ばれるたびに引く。
describe("TestRunLeadGuarded", () => {
  function setup(): { taskDir: string; own: string; member: string } {
    const taskDir = tempDir();
    const own = path.join(taskDir, "aurora");
    const member = path.join(taskDir, "nimbus");
    mkdirSync(own);
    mkdirSync(member);
    return { taskDir, own, member };
  }

  test("リードの worktree は編集でき、エージェントの worktree は編集できない", async () => {
    const { taskDir, own, member } = setup();
    const hooks = guardHooks(leadScope(taskDir, { own: [own], agents: [member] }), noSecrets);
    // 付け方はエージェントと同じ
    expect(hooks.PreToolUse?.[0]?.matcher).toBe(guardMatcher);
    expect(hooks.PreToolUse?.[0]?.onFailure).toBe("block");
    expect(hooks.PreSkillShellCommand?.[0]?.onFailure).toBe("block");
    const hook = hooks.PreToolUse?.[0]?.hooks[0];
    if (hook === undefined) throw new Error("フックが無い");
    const signal = new AbortController().signal;
    expect(await hook(pre("Write", { file_path: path.join(own, "a.txt") }, taskDir), "toolu_1", { signal })).toEqual(
      {},
    );
    expect(await hook(pre("Write", { file_path: path.join(member, "a.txt") }, taskDir), "toolu_1", { signal })).toEqual(
      deny("tsumugi: リードの worktree の外のファイルは編集できません。"),
    );
  });

  test("スキルの ! のシェルでもエージェントの worktree に書けない", async () => {
    const { taskDir, own, member } = setup();
    const hook = guardHooks(leadScope(taskDir, { own: [own], agents: [member] }), noSecrets).PreSkillShellCommand?.[0]
      ?.hooks[0];
    if (hook === undefined) throw new Error("フックが無い");
    const input = {
      hook_event_name: "PreSkillShellCommand",
      tool_name: "Bash",
      tool_input: { command: "git -C nimbus commit -m x" },
      tool_use_id: "skill_1",
      command_name: "tsumugi:lead",
      invoked_by: "claude",
      cwd: taskDir,
      session_id: "s",
      transcript_path: "",
    } as HookInput;
    expect(await hook(input, undefined, { signal: new AbortController().signal })).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreSkillShellCommand",
        permissionDecision: "deny",
        permissionDecisionReason: "tsumugi: エージェントの worktree は読むだけにしてください。",
      },
    });
  });
});

describe("guardHooks", () => {
  test("範囲があれば PreToolUse に決まった matcher で付け、失敗したら止める", () => {
    const wt = tempDir();
    const got = guardHooks(scope(wt), noSecrets);
    expect(Object.keys(got)).toEqual(["PreToolUse", "PreSkillShellCommand"]);
    const matchers = got.PreToolUse ?? [];
    // 2 つ目は、読ませない場所のフック
    expect(matchers).toHaveLength(2);
    // 編集とシェルの道具に、任意のシェルのコマンドを流す Monitor と Agent を足したもの
    // Agent は isolation: "worktree" で worktree を作らせないために見る
    expect(matchers[0]?.matcher).toBe("Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Monitor|Agent");
    expect(guardMatcher.split("|")).toContain("Monitor");
    expect(guardMatcher.split("|")).toContain("Agent");
    expect(matchers[0]?.onFailure).toBe("block");
    expect(matchers[0]?.hooks).toHaveLength(1);
  });

  test("範囲があれば PreSkillShellCommand にも matcher 無しで付け、失敗したら止める", () => {
    const wt = tempDir();
    const matchers = guardHooks(scope(wt), noSecrets).PreSkillShellCommand ?? [];
    // 2 つ目は、読ませない場所のフック
    expect(matchers).toHaveLength(2);
    // 道具の名前(Bash か PowerShell)を問わず全部を見る
    expect(matchers[0]?.matcher).toBeUndefined();
    expect(matchers[0]?.onFailure).toBe("block");
    expect(matchers[0]?.hooks).toHaveLength(1);
  });

  test("付けたフックは範囲を閉包に持つ", async () => {
    const wt = tempDir();
    const hook = guardHooks(scope(wt), noSecrets).PreToolUse?.[0]?.hooks[0];
    if (hook === undefined) throw new Error("フックが無い");
    const out = await hook(pre("Write", { file_path: "/elsewhere/x.txt" }, wt), "toolu_1", {
      signal: new AbortController().signal,
    });
    expect(isDeny(out)).toBe(true);
  });
});

// Review Focus 2: フックの中で投げた・入力が読めない → 拒否(fail closed)。
describe("Review Focus", () => {
  test("範囲を読むところで投げても拒否", async () => {
    const wt = tempDir();
    const broken = {
      get worktree(): fspath.Abs {
        throw new Error("boom");
      },
      kind: "agent",
      taskDir: fspath.zeroAbs,
    } as GuardScope;
    expect(isDeny(await call(broken, pre("Write", { file_path: path.join(wt, "a.txt") }, wt)))).toBe(true);
  });

  test("入力そのものが壊れていても拒否", async () => {
    const wt = tempDir();
    const hook = preToolUseHook(scope(wt));
    const signal = new AbortController().signal;
    for (const bad of [null, undefined, 42, "x", { hook_event_name: "PreToolUse" }]) {
      expect(isDeny(await hook(bad as unknown as HookInput, "toolu_1", { signal }))).toBe(true);
    }
  });

  test("tool_input の値が文字列でなければ拒否", async () => {
    const wt = tempDir();
    for (const [tool, input] of [
      ["Write", { file_path: 42 }],
      ["Edit", { file_path: null }],
      ["Bash", { command: ["git", "switch", "main"] }],
      ["NotebookEdit", { notebook_path: { p: 1 } }],
    ] as const) {
      expect(isDeny(await call(scope(wt), pre(tool, input, wt)))).toBe(true);
    }
  });

  test("cwd が文字列でなければ拒否", async () => {
    const wt = tempDir();
    const input = { ...pre("Write", { file_path: "a.txt" }, wt), cwd: 1 } as unknown as HookInput;
    expect(isDeny(await call(scope(wt), input))).toBe(true);
  });

  test("PreToolUse でない出来事も拒否", async () => {
    const wt = tempDir();
    const input = {
      hook_event_name: "PostToolUse",
      cwd: wt,
      session_id: "s",
      transcript_path: "",
    } as unknown as HookInput;
    expect(isDeny(await call(scope(wt), input))).toBe(true);
  });

  test("Monitor のコマンドも Bash と同じに判定する", async () => {
    const wt = tempDir();
    expect(await call(scope(wt), pre("Monitor", { command: "git switch main", description: "d" }, wt))).toEqual(
      deny("tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"),
    );
    expect(await call(scope(wt), pre("Monitor", { command: "tail -f log.txt", description: "d" }, wt))).toEqual({});
  });
});

// スキルの ! のシェル(PreSkillShellCommand)にも、エージェントのときは同じガードを掛ける(段階 4 の申し送り)。
describe("PreSkillShellCommand", () => {
  // PreSkillShellCommand のフックの入力(SDK の PreSkillShellCommandHookInput)。
  function skill(toolName: string, toolInput: unknown, cwd: string): HookInput {
    return {
      hook_event_name: "PreSkillShellCommand",
      tool_name: toolName,
      tool_input: toolInput as { command: string },
      tool_use_id: "skill_1",
      command_name: "tsumugi:agent-rules",
      invoked_by: "claude",
      cwd,
      session_id: "s",
      transcript_path: "",
    };
  }

  function callSkill(s: GuardScope, input: HookInput): Promise<HookJSONOutput> {
    return preSkillShellCommandHook(s)(input, undefined, { signal: new AbortController().signal });
  }

  function denySkill(reason: string): HookJSONOutput {
    return {
      hookSpecificOutput: {
        hookEventName: "PreSkillShellCommand",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    };
  }

  test("ブランチの切り替えは拒否", async () => {
    const wt = tempDir();
    expect(await callSkill(scope(wt), skill("Bash", { command: "git switch main" }, wt))).toEqual(
      denySkill("tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"),
    );
  });

  test("害の無いコマンドは何も書かない", async () => {
    const wt = tempDir();
    expect(await callSkill(scope(wt), skill("Bash", { command: "git status" }, wt))).toEqual({});
  });

  test("PowerShell は道具と同じく拒否", async () => {
    const wt = tempDir();
    expect(await callSkill(scope(wt), skill("PowerShell", { command: "Get-ChildItem" }, wt))).toEqual(
      denySkill("tsumugi: PowerShell のツールは使えません。Bash を使ってください。"),
    );
  });

  test("壊れた入力は拒否", async () => {
    const wt = tempDir();
    const signal = new AbortController().signal;
    const hook = preSkillShellCommandHook(scope(wt));
    const bad: unknown[] = [
      null,
      42,
      { hook_event_name: "PreSkillShellCommand" },
      skill("Bash", "{not json", wt),
      skill("Bash", { command: ["git", "switch", "main"] }, wt),
      { ...skill("Bash", { command: "git status" }, wt), cwd: 1 },
      { ...skill("Bash", { command: "git status" }, wt), tool_name: 1 },
      // 別の出来事の入力が来たら読めないものとする
      pre("Bash", { command: "git status" }, wt),
    ];
    for (const b of bad) {
      expect(await hook(b as HookInput, undefined, { signal })).toEqual(
        denySkill("tsumugi: ツールの入力が読めません。"),
      );
    }
  });

  test("Bash と PowerShell のほかの道具の名前は、害の無いコマンドでも拒否", async () => {
    const wt = tempDir();
    // 名前は大文字と小文字まで合っていなければならない(bash は Bash ではない)
    for (const name of ["Agent", "Zsh", "bash", "Edit", "Monitor", ""]) {
      for (const cmd of ["git switch main", "git status"]) {
        expect(await callSkill(scope(wt), skill(name, { command: cmd }, wt))).toEqual(
          denySkill("tsumugi: ツールの入力が読めません。"),
        );
      }
    }
  });

  test("PreToolUse のフックは PreSkillShellCommand の入力を拒否する", async () => {
    const wt = tempDir();
    expect(isDeny(await call(scope(wt), skill("Bash", { command: "git status" }, wt)))).toBe(true);
  });

  test("guardHooks で付けたフックは範囲を閉包に持つ", async () => {
    const wt = tempDir();
    const hook = guardHooks(scope(wt), noSecrets).PreSkillShellCommand?.[0]?.hooks[0];
    if (hook === undefined) throw new Error("フックが無い");
    expect(
      await hook(skill("Bash", { command: "git switch main" }, wt), undefined, {
        signal: new AbortController().signal,
      }),
    ).toEqual(
      denySkill("tsumugi: ブランチの切り替えと git worktree は使えません。今のブランチのまま作業してください。"),
    );
  });
});

describe("読ませない場所のフック", () => {
  test("どの道具にも(matcher 無しで)掛かり、触れる呼び出しを拒否する", async () => {
    const wt = tempDir();
    const dir = path.join(tempDir(), "dev.kukv.tsumugi", "remote");
    const m = guardHooks(scope(wt), { paths: [path.join(wt, "ほかの場所", "remote"), dir], home: wt }).PreToolUse?.[1];
    const hook = m?.hooks[0];
    if (m === undefined || hook === undefined) throw new Error("フックが無い");
    expect(m.matcher).toBeUndefined();
    expect(m.onFailure).toBe("block");
    const signal = new AbortController().signal;
    expect(await hook(pre("Read", { file_path: path.join(dir, "key") }, wt), "toolu_1", { signal })).toEqual(
      deny("tsumugi: リモート接続の鍵の置き場所は読めません。"),
    );
    expect(await hook(pre("Read", { file_path: path.join(wt, "a.txt") }, wt), "toolu_1", { signal })).toEqual({});
  });

  test("スキルの ! のシェルにも掛かる", async () => {
    const wt = tempDir();
    const dir = path.join(tempDir(), "dev.kukv.tsumugi", "remote");
    const hook = guardHooks(scope(wt), { paths: [dir], home: wt }).PreSkillShellCommand?.[1]?.hooks[0];
    if (hook === undefined) throw new Error("フックが無い");
    const input = {
      ...pre("Bash", { command: `cat "${dir}/key"` }, wt),
      hook_event_name: "PreSkillShellCommand",
    } as HookInput;
    expect(await hook(input, undefined, { signal: new AbortController().signal })).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreSkillShellCommand",
        permissionDecision: "deny",
        permissionDecisionReason: "tsumugi: リモート接続の鍵の置き場所は読めません。",
      },
    });
  });
});

describe("鍵を使えなかった結果への案内", () => {
  test("アプリが代わりに送る PC でだけ付け、鍵の失敗にだけ足す", async () => {
    const wt = tempDir();
    expect(guardHooks(scope(wt), noSecrets).PostToolUse).toBeUndefined();
    const hooks = guardHooks({ ...scope(wt), hostGit: true }, noSecrets);
    for (const event of ["PostToolUse", "PostToolUseFailure"] as const) {
      const hook = hooks[event]?.[0]?.hooks[0];
      if (hook === undefined) throw new Error("フックが無い");
      const run = (text: string) =>
        hook({ hook_event_name: event, tool_response: text } as never, undefined, {
          signal: new AbortController().signal,
        });
      expect(await run("ok")).toEqual({});
      for (const text of ["git@x: Permission denied (publickey).", "fatal: Could not read from remote repository."]) {
        expect(JSON.stringify(await run(text))).toContain("ssh の submodule と Git LFS");
      }
    }
  });
});
