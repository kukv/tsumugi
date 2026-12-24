// ガード(infra/agent/guard.ts)を Claude の PreToolUse フックにする(Go の同梱プラグインの hooks/hooks.json と `tsumugi hook` に当たる)。
// Go は別のプロセスで環境変数から範囲を読んでいた。TS はアプリの中の関数で、範囲は閉包に持つ。
import type { HookCallback, HookCallbackMatcher, HookEvent, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { GuardScope } from "../../../app/session/cli";
import type { Maybe } from "../../../domain/maybe";
import { checkTool } from "../guard";

// フックを掛ける道具(Go の hooks.json の matcher と同じ)。
export const guardMatcher = "Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell";

const reasonUnreadable = "tsumugi: 道具の入力が読めません。";

function deny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  };
}

// preToolUseHook は scope の外に出る道具の呼び出しを拒否するフックを返す。
// 許可のときは {} を返す(allow を返すと利用者の権限設定を飛ばしてしまうため。Go も何も書かなかった)。
// 何が起きても投げず、確かめられなければ拒否する(fail closed)。
export function preToolUseHook(scope: GuardScope): HookCallback {
  return async (input, _toolUseID, { signal }) => {
    try {
      const raw: unknown = input;
      if (typeof raw !== "object" || raw === null) {
        return deny(reasonUnreadable);
      }
      const rec = raw as Record<string, unknown>;
      // PreToolUse にだけ付けるので、ほかの出来事は来ない。来ても止める形が無いので何も決めない
      if (rec["hook_event_name"] !== undefined && rec["hook_event_name"] !== "PreToolUse") {
        return {};
      }
      const toolName = rec["tool_name"];
      const cwd = rec["cwd"];
      if (rec["hook_event_name"] !== "PreToolUse" || typeof toolName !== "string" || typeof cwd !== "string") {
        return deny(reasonUnreadable);
      }
      const v = await checkTool(scope, toolName, rec["tool_input"], cwd, signal);
      return v.deny ? deny(v.reason) : {};
    } catch {
      return deny("tsumugi: 道具の呼び出しを確かめられませんでした。");
    }
  };
}

// guardHooks は Options.hooks に入れるフック。範囲が無い(オーケストレーター)なら付けない。
// onFailure は "block" にする(既定の "continue" だと、フックが投げたり変な値を返したりしたときに道具が動く)。
export function guardHooks(guard: Maybe<GuardScope>): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  if (!guard.ok) {
    return {};
  }
  return { PreToolUse: [{ matcher: guardMatcher, hooks: [preToolUseHook(guard.value)], onFailure: "block" }] };
}
