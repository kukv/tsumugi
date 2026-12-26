import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, test } from "bun:test";
import { type WsHandlers, wsTools } from "../../../app/orchestration/tools";
import type { ToolSpec } from "../../../app/session/cli";
import * as agent from "../../../domain/agent/agent";
import * as timeline from "../../../domain/timeline/timeline";
import { mcpServer, serverName, wsToolsPattern } from "./tools";

// JSON-RPC の行をやりとりする、メモリの上の MCP の通信路(CLI の代わり)。
// MCP SDK を依存に足さないよう、McpServer.connect が求める形(start・send・close と onmessage)だけを持つ。
type Rpc = { jsonrpc: "2.0"; id?: number; method?: string; params?: unknown; result?: unknown; error?: unknown };

type Request = (method: string, params?: unknown) => Promise<Rpc>;

async function connect(server: McpSdkServerConfigWithInstance): Promise<Request> {
  const waiting = new Map<number, (m: Rpc) => void>();
  const transport = {
    onmessage: undefined as ((m: Rpc) => void) | undefined,
    async start() {},
    async close() {},
    async send(m: Rpc) {
      if (m.id !== undefined) waiting.get(m.id)?.(m);
    },
  };
  await server.instance.connect(transport as never);
  let next = 1;
  const request = (method: string, params: unknown = {}) =>
    new Promise<Rpc>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      transport.onmessage?.({ jsonrpc: "2.0", id, method, params });
    });
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "v0" },
  });
  transport.onmessage?.({ jsonrpc: "2.0", method: "notifications/initialized" });
  return request;
}

type ListedTool = {
  name: string;
  description: string;
  inputSchema: { properties?: Record<string, { type: string; description?: string }>; required?: string[] };
};

async function listTools(server: McpSdkServerConfigWithInstance): Promise<ListedTool[]> {
  const call = await connect(server);
  return ((await call("tools/list")).result as { tools: ListedTool[] }).tools;
}

function spec(over: Partial<ToolSpec> = {}): ToolSpec {
  return {
    name: "ws_echo",
    description: "返す",
    input: { a: { description: "必須", optional: false }, b: { description: "任意", optional: true } },
    handle: async (args) => ({ text: JSON.stringify(args), isError: false }),
    ...over,
  };
}

const noHandlers: WsHandlers = {
  message: async () => {},
  list: async () => [],
  spawn: async () => {
    throw new Error("呼ばない");
  },
  branch: async (_caller, name) => name,
  add: async () => {
    throw new Error("呼ばない");
  },
  submitSpec: async () => {},
  approve: async () => ({ approved: true, notified: true }),
};

describe("mcpServer", () => {
  test("サーバーの名前は tsumugi で、道具の名前は timeline の toolWs* と並ぶ", async () => {
    const server = mcpServer([
      ...wsTools(agent.roleAgent, agent.newID(), noHandlers, false),
      ...wsTools(agent.roleOrchestrator, agent.newID(), noHandlers, false).filter((t) => t.name === "ws_spawn"),
    ]);
    expect(server.type).toBe("sdk");
    expect(server.name).toBe("tsumugi");
    expect(serverName).toBe("tsumugi");
    const names = (await listTools(server)).map((t) => `mcp__${serverName}__${t.name}`).sort();
    expect(names).toEqual([timeline.toolWsBranch, timeline.toolWsLs, timeline.toolWsMsg, timeline.toolWsSpawn].sort());
    // アダプターが許可リストに足す mcp__tsumugi__* が全部を覆う
    for (const n of names) expect(n.startsWith(wsToolsPattern.slice(0, -1))).toBe(true);
    expect(wsToolsPattern).toBe("mcp__tsumugi__*");
  });

  test("入力の形は文字列で、optional でないものが必須になり、説明が付く", async () => {
    const [t] = await listTools(mcpServer([spec()]));
    expect(t?.name).toBe("ws_echo");
    expect(t?.description).toBe("返す");
    expect(t?.inputSchema.properties).toEqual({
      a: { type: "string", description: "必須" },
      b: { type: "string", description: "任意" },
    });
    expect(t?.inputSchema.required).toEqual(["a"]);
  });

  test("入力の無い道具は引数を持たない", async () => {
    const [t] = await listTools(mcpServer([spec({ input: {} })]));
    expect(t?.inputSchema.properties ?? {}).toEqual({});
    expect(t?.inputSchema.required ?? []).toEqual([]);
  });

  test("ws_* の入力の形", async () => {
    const tools = await listTools(
      mcpServer([
        ...wsTools(agent.roleAgent, agent.newID(), noHandlers, false),
        ...wsTools(agent.roleOrchestrator, agent.newID(), noHandlers, false).filter((t) => t.name === "ws_spawn"),
      ]),
    );
    const byName = new Map(tools.map((t) => [t.name, t.inputSchema]));
    expect(Object.keys(byName.get("ws_msg")?.properties ?? {}).sort()).toEqual(["text", "to"]);
    expect(byName.get("ws_msg")?.required?.sort()).toEqual(["text", "to"]);
    expect(Object.keys(byName.get("ws_ls")?.properties ?? {})).toEqual([]);
    expect(byName.get("ws_spawn")?.required?.sort()).toEqual(["instruction", "repo"]);
    expect(byName.get("ws_branch")?.required).toEqual(["name"]);
  });

  test("呼ぶと ToolResult を CallToolResult にして返す", async () => {
    const call = await connect(mcpServer([spec()]));
    const res = await call("tools/call", { name: "ws_echo", arguments: { a: "x" } });
    expect(res.result).toEqual({ content: [{ type: "text", text: '{"a":"x"}' }] });
  });

  test("isError の ToolResult は isError の CallToolResult になる", async () => {
    const call = await connect(
      mcpServer([spec({ handle: async () => ({ text: "エージェントは 5 体までです", isError: true }) })]),
    );
    const res = await call("tools/call", { name: "ws_echo", arguments: { a: "x" } });
    expect(res.result).toEqual({ content: [{ type: "text", text: "エージェントは 5 体までです" }], isError: true });
  });

  test("文字列でない引数は道具を呼ばずにエラーになる", async () => {
    let called = false;
    const call = await connect(
      mcpServer([
        spec({
          handle: async () => {
            called = true;
            return { text: "", isError: false };
          },
        }),
      ]),
    );
    const res = await call("tools/call", { name: "ws_echo", arguments: { a: 5 } });
    expect((res.result as { isError?: boolean }).isError).toBe(true);
    expect(called).toBe(false);
  });

  test("取り消しの signal を道具の処理に渡す", async () => {
    let got: AbortSignal | undefined;
    const call = await connect(
      mcpServer([
        spec({
          handle: async (_args, signal) => {
            got = signal;
            return { text: "", isError: false };
          },
        }),
      ]),
    );
    await call("tools/call", { name: "ws_echo", arguments: { a: "x" } });
    expect(got).toBeInstanceOf(AbortSignal);
  });

  test("閉包の caller が道具の処理に届く", async () => {
    // Review Focus 5 を MCP の呼び出しを通して確かめる
    const c1 = agent.newID();
    const c2 = agent.newID();
    const seen: string[] = [];
    const h: WsHandlers = {
      ...noHandlers,
      branch: async (caller, name) => {
        seen.push(caller.toString());
        return name;
      },
    };
    const s1 = await connect(mcpServer(wsTools(agent.roleAgent, c1, h, false)));
    const s2 = await connect(mcpServer(wsTools(agent.roleAgent, c2, h, false)));
    await s2("tools/call", { name: "ws_branch", arguments: { name: "x" } });
    const res = await s1("tools/call", { name: "ws_branch", arguments: { name: "y" } });
    expect(res.result).toEqual({
      content: [{ type: "text", text: "ブランチ y を切りました。このブランチで作業してください" }],
    });
    expect(seen).toEqual([c2.toString(), c1.toString()]);
  });
});
