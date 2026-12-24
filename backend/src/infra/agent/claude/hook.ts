// ガード(infra/agent/guard.ts)を Claude の PreToolUse と PreSkillShellCommand のフックにする(Go の同梱プラグインの hooks/hooks.json と `tsumugi hook` に当たる)。
// Go は別のプロセスで環境変数から範囲を読んでいた。TS はアプリの中の関数で、範囲は閉包に持つ。
import type { HookCallback, HookCallbackMatcher, HookEvent, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { GuardScope } from "../../../app/session/cli";
import type { Maybe } from "../../../domain/maybe";
import { checkTool, reasonFailed, reasonUnreadable } from "../guard";

// フックを掛ける道具(Go の hooks.json の matcher に、任意のシェルのコマンドを流す Monitor と、
// isolation: "worktree" で worktree を作れる Agent を足したもの)。
export const guardMatcher = "Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Monitor|Agent";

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
// 許可のときは {} を返す(allow を返すと利用者の権限設定を飛ばしてしまうため。Go も何も書かなかった)。
// 何が起きても投げず、確かめられなければ拒否する(fail closed)。
export function preToolUseHook(scope: GuardScope): HookCallback {
  return guardHook("PreToolUse", scope);
}

// preSkillShellCommandHook はスキルの ! のシェルのコマンドを、道具の呼び出しと同じに判定するフックを返す。
// 入力の tool_name は道具の名前(Bash か PowerShell)で、tool_input.command がコマンド(SDK の PreSkillShellCommandHookInput)。
// 許可のときと、確かめられないときの扱いは preToolUseHook と同じ。
export function preSkillShellCommandHook(scope: GuardScope): HookCallback {
  return guardHook("PreSkillShellCommand", scope);
}

function guardHook(event: GuardEvent, scope: GuardScope): HookCallback {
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
      const v = await checkTool(scope, toolName, rec["tool_input"], cwd, signal);
      return v.deny ? deny(event, v.reason) : {};
    } catch {
      return deny(event, reasonFailed);
    }
  };
}

// guardHooks は Options.hooks に入れるフック。範囲が無い(オーケストレーター)なら付けない。
// onFailure は "block" にする(既定の "continue" だと、フックが投げたり変な値を返したりしたときに道具が動く)。
export function guardHooks(guard: Maybe<GuardScope>): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  if (!guard.ok) {
    return {};
  }
  // スキルの ! のシェルには matcher を付けず、道具の名前を問わず全部を見る
  return {
    PreToolUse: [{ matcher: guardMatcher, hooks: [preToolUseHook(guard.value)], onFailure: "block" }],
    PreSkillShellCommand: [{ hooks: [preSkillShellCommandHook(guard.value)], onFailure: "block" }],
  };
}
