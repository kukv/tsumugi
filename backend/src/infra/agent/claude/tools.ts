// ToolSpec を Agent SDK の in-process の MCP サーバーに結びつける。
// CLI からは道具が mcp__<サーバー名>__<道具の名前> に見える(domain/timeline の toolWs* と wsToolsPattern)。
import {
  type CanUseTool,
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Ask, ToolResult, ToolSpec } from "../../../app/session/cli";

// 道具の処理が返す MCP の CallToolResult(SDK は型を export しないので tool() の引数から取る)。
type CallToolResult = Awaited<ReturnType<Parameters<typeof tool>[3]>>;

// in-process の MCP サーバーの名前。Options.mcpServers のキーにも同じ名前を使う。
export const serverName = "tsumugi";

// このサーバーの道具の全部。道具を渡されたセッションの許可リストに足す(確認なしで呼べるように)。
export const wsToolsPattern = `mcp__${serverName}__*`;

// mcpServer は tools を持つ MCP サーバーを返す。セッションごとに作る(道具は閉包で呼び出し元のエージェントを持つため)。
// canUseTool は、道具が自分で利用者に許可を求めるときに使う(Claude の許可確認と同じ画面で受ける)。
export function mcpServer(tools: readonly ToolSpec[], canUseTool: CanUseTool): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: serverName,
    version: "0.1.0",
    tools: tools.map((t) => sdkTool(t, askWith(canUseTool, `mcp__${serverName}__${t.name}`))),
  });
}

// askWith は canUseTool で利用者に確かめる Ask を返す。道具は許可リストにあって CLI は確認を出さないので、アプリが自分で出す。
function askWith(canUseTool: CanUseTool, toolName: string): Ask {
  return async (input, signal = new AbortController().signal) => {
    const id = randomUUID();
    const r = await canUseTool(toolName, { ...input }, { signal, requestId: id, toolUseID: id });
    return r?.behavior === "allow";
  };
}

// 入力は全部文字列(ToolSpec の決まり)。文字列でない引数は、MCP サーバーが処理を呼ぶ前にエラーにする。
function sdkTool(spec: ToolSpec, ask: Ask) {
  const shape = Object.fromEntries(
    Object.entries(spec.input).map(([name, v]) => [
      name,
      (v.optional ? z.string().optional() : z.string()).describe(v.description),
    ]),
  );
  return tool(spec.name, spec.description, shape, async (args, extra) =>
    toCallToolResult(await spec.handle(args as Record<string, string>, signalOf(extra), ask)),
  );
}

// extra は MCP の要求の付帯情報(型は unknown)。取り消しの signal があれば取り出す。
function signalOf(extra: unknown): AbortSignal | undefined {
  if (typeof extra !== "object" || extra === null) return undefined;
  const s = (extra as { signal?: unknown }).signal;
  return s instanceof AbortSignal ? s : undefined;
}

function toCallToolResult(r: ToolResult): CallToolResult {
  const out: CallToolResult = { content: [{ type: "text", text: r.text }] };
  if (r.isError) out.isError = true;
  return out;
}
