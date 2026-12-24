// ToolSpec を Agent SDK の in-process の MCP サーバーに結びつける(Go の同梱プラグインの .mcp.json と `tsumugi mcp` に当たる)。
// CLI からは道具が mcp__<サーバー名>__<道具の名前> に見える(domain/timeline の toolWs* と wsToolsPattern)。
import { createSdkMcpServer, type McpSdkServerConfigWithInstance, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ToolResult, ToolSpec } from "../../../app/session/cli";

// 道具の処理が返す MCP の CallToolResult(SDK は型を export しないので tool() の引数から取る)。
type CallToolResult = Awaited<ReturnType<Parameters<typeof tool>[3]>>;

// in-process の MCP サーバーの名前。Options.mcpServers のキーにも同じ名前を使う。
export const serverName = "tsumugi";

// このサーバーの道具の全部。道具を渡されたセッションの許可リストに足す(確認なしで呼べるように。Go の internal/desktop/spec.go の wsTools)。
export const wsToolsPattern = `mcp__${serverName}__*`;

// mcpServer は tools を持つ MCP サーバーを返す。セッションごとに作る(道具は閉包で呼び出し元のエージェントを持つため)。
export function mcpServer(tools: readonly ToolSpec[]): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: serverName, version: "0.1.0", tools: tools.map(sdkTool) });
}

// 入力は全部文字列(ToolSpec の決まり)。文字列でない引数は、MCP サーバーが処理を呼ぶ前にエラーにする。
function sdkTool(spec: ToolSpec) {
  const shape = Object.fromEntries(
    Object.entries(spec.input).map(([name, v]) => [
      name,
      (v.optional ? z.string().optional() : z.string()).describe(v.description),
    ]),
  );
  return tool(spec.name, spec.description, shape, async (args, extra) =>
    toCallToolResult(await spec.handle(args as Record<string, string>, signalOf(extra))),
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
