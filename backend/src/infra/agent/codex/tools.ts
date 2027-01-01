// ToolSpec を codex の dynamicTools に結びつける。
// codex からは道具の名前のまま(ws_msg など)に見える。記録には、Claude と同じ名前(domain/timeline の toolWs*)で残す。
import type { Ask, ToolResult, ToolSpec } from "../../../app/session/cli";
import { errorText } from "../../../domain/errors";
import { type Obj, obj } from "./json";

// recordName は記録に残す道具の名前。
export function recordName(tool: string): string {
  return `mcp__tsumugi__${tool}`;
}

// dynamicTools は thread/start に渡す道具の一覧。再開のときは渡し直せず、会話に残ったものが使われる。
export function dynamicTools(tools: readonly ToolSpec[]): Obj[] {
  return tools.map((t) => ({
    type: "function",
    name: t.name,
    description: t.description,
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(t.input).map(([name, v]) => [name, { type: "string", description: v.description }]),
      ),
      required: Object.keys(t.input).filter((name) => t.input[name]?.optional === false),
      additionalProperties: false,
    },
  }));
}

// callTool は道具を呼ぶ。投げず、失敗は道具のエラーにする。
// 会話を始めたときに渡して、今は渡されていない道具(承認の設定を変えたあとの ws_spec など)は断る。
export async function callTool(
  tools: readonly ToolSpec[],
  name: string,
  input: unknown,
  signal: AbortSignal,
  ask: Ask,
): Promise<ToolResult> {
  const spec = tools.find((t) => t.name === name);
  if (spec === undefined) return { text: `${name} は今は使えません`, isError: true };
  const given = obj(input);
  const args: Record<string, string> = {};
  for (const [key, { optional }] of Object.entries(spec.input)) {
    const v = given[key];
    if (typeof v === "string") args[key] = v;
    else if (!optional || (v !== undefined && v !== null)) {
      return { text: `${key} を文字列で渡してください`, isError: true };
    }
  }
  try {
    return await spec.handle(args, signal, ask);
  } catch (e) {
    return { text: errorText(e), isError: true };
  }
}

// toolResponse は item/tool/call への返事。
export function toolResponse(r: ToolResult): Obj {
  return { contentItems: [{ type: "inputText", text: r.text }], success: !r.isError };
}
