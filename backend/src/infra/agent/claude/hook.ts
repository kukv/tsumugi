// ガード(infra/agent/guard.ts)を Claude の PreToolUse と PreSkillShellCommand のフックにする。
// フックはアプリの中の関数で、範囲は閉包に持つ。
import type { HookCallback, HookCallbackMatcher, HookEvent, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { GuardScope } from "../../../domain/guard/guard";
import { checkTool, type GuardVerdict, reasonFailed, reasonUnreadable } from "../guard";
import { checkSecrets } from "../secret";

// 役割の範囲のフックを掛ける道具(編集とシェルの道具に、任意のシェルのコマンドを流す Monitor と、
// isolation: "worktree" で worktree を作れる Agent を足したもの)。
export const guardMatcher = "Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Monitor|Agent";

// 読ませない場所(絶対パス)と、~ を展開するホーム。
export type Secrets = { readonly paths: readonly string[]; readonly home: string };

// 道具の呼び出しを確かめて、拒否するかを返す。
type Check = (toolName: string, input: unknown, cwd: string, signal: AbortSignal) => Promise<GuardVerdict>;

// ガードを掛ける出来事。PreSkillShellCommand は、スキルの本文の ! のシェルのコマンド(道具の呼び出しを通らない)。
type GuardEvent = "PreToolUse" | "PreSkillShellCommand";

// スキルの ! のシェルを動かす道具(SDK の PreSkillShellCommandHookInput の tool_name)。matcher を付けないので、
// ほかの名前が来ても checkTool に渡さず拒否する(checkTool は知らない道具を通すため)。
const skillShellTools: readonly string[] = ["Bash", "PowerShell"];

function deny(event: GuardEvent, reason: string): HookJSONOutput {
  const d = { permissionDecision: "deny", permissionDecisionReason: reason } as const;
  return {
    hookSpecificOutput:
      event === "PreToolUse" ? { hookEventName: "PreToolUse", ...d } : { hookEventName: "PreSkillShellCommand", ...d },
  };
}

// preToolUseHook は scope の外に出る道具の呼び出しを拒否するフックを返す。
// 許可のときは {} を返す(allow を返すと利用者の権限設定を飛ばしてしまうため)。
// 何が起きても投げず、確かめられなければ拒否する(fail closed)。
export function preToolUseHook(scope: GuardScope): HookCallback {
  return guardHook("PreToolUse", scopeCheck(scope));
}

// preSkillShellCommandHook はスキルの ! のシェルのコマンドを、道具の呼び出しと同じに判定するフックを返す。
// 入力の tool_name は道具の名前(Bash か PowerShell)で、tool_input.command がコマンド(SDK の PreSkillShellCommandHookInput)。
// 許可のときと、確かめられないときの扱いは preToolUseHook と同じ。
export function preSkillShellCommandHook(scope: GuardScope): HookCallback {
  return guardHook("PreSkillShellCommand", scopeCheck(scope));
}

// secretHook は読ませない場所に触れる道具の呼び出しを拒否するフックを返す。許可のときと、確かめられないときの扱いは preToolUseHook と同じ。
export function secretHook(event: GuardEvent, secrets: Secrets): HookCallback {
  return guardHook(event, (tool, input, cwd, signal) =>
    checkSecrets(secrets.paths, secrets.home, tool, input, cwd, signal),
  );
}

function scopeCheck(scope: GuardScope): Check {
  return (tool, input, cwd, signal) => checkTool(scope, tool, input, cwd, signal);
}

function guardHook(event: GuardEvent, check: Check): HookCallback {
  return async (input, _toolUseID, { signal }) => {
    try {
      const raw: unknown = input;
      if (typeof raw !== "object" || raw === null) {
        return deny(event, reasonUnreadable);
      }
      const rec = raw as Record<string, unknown>;
      // 付けた出来事のほかは来ない。来たら入力が読めないものとして拒否する
      const toolName = rec["tool_name"];
      const cwd = rec["cwd"];
      if (rec["hook_event_name"] !== event || typeof toolName !== "string" || typeof cwd !== "string") {
        return deny(event, reasonUnreadable);
      }
      if (event === "PreSkillShellCommand" && !skillShellTools.includes(toolName)) {
        return deny(event, reasonUnreadable);
      }
      const v = await check(toolName, rec["tool_input"], cwd, signal);
      return v.deny ? deny(event, v.reason) : {};
    } catch {
      return deny(event, reasonFailed);
    }
  };
}

// 鍵を使えずに失敗したときに git と ssh が出す文。
const keyFailures: readonly string[] = ["Permission denied (publickey)", "Could not read from remote repository"];
const keyNote =
  "tsumugi: サンドボックスの中では鍵を使えません。このリポの取得と push は ws_fetch と ws_push を使ってください。ssh の submodule と Git LFS、ほかのリポの ssh での取得は、ここではできません。要るなら、利用者に頼んでください。";

// keyFailureHook は、Bash の結果に鍵を使えなかった文があれば、できることを足して知らせるフックを返す。止めも許しもしない。
export function keyFailureHook(event: "PostToolUse" | "PostToolUseFailure"): HookCallback {
  return async (input) => {
    const text = JSON.stringify(input) ?? "";
    if (!keyFailures.some((f) => text.includes(f))) return {};
    return { hookSpecificOutput: { hookEventName: event, additionalContext: keyNote } };
  };
}

// guardHooks は Options.hooks に入れるフック。範囲があれば(エージェントにもリードにも)付け、無ければ付けない。
// アプリが git の push と取得を代わりにするとき(hostGit)は、鍵を使えなかった結果に案内を足す。
// 読ませない場所のフックは matcher を付けず、全部の道具に掛ける(読む道具にも、利用者の MCP の道具にも)。
// onFailure は "block" にする(既定の "continue" だと、フックが投げたり変な値を返したりしたときに道具が動く)。
export function guardHooks(
  guard: GuardScope | undefined,
  secrets: Secrets,
): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  if (guard === undefined) {
    return {};
  }
  // スキルの ! のシェルには matcher を付けず、道具の名前を問わず全部を見る
  return {
    PreToolUse: [
      { matcher: guardMatcher, hooks: [preToolUseHook(guard)], onFailure: "block" },
      { hooks: [secretHook("PreToolUse", secrets)], onFailure: "block" },
    ],
    PreSkillShellCommand: [
      { hooks: [preSkillShellCommandHook(guard)], onFailure: "block" },
      { hooks: [secretHook("PreSkillShellCommand", secrets)], onFailure: "block" },
    ],
    ...(guard.hostGit === true
      ? {
          PostToolUse: [{ matcher: "Bash", hooks: [keyFailureHook("PostToolUse")] }],
          PostToolUseFailure: [{ matcher: "Bash", hooks: [keyFailureHook("PostToolUseFailure")] }],
        }
      : {}),
  };
}
