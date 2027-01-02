// 偽の claude が、本物の Agent SDK と約束どおりに話せることを確かめる。ここが崩れると、シナリオの失敗が偽物のせいか製品のせいか分からない。
import { type Options, query, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mcpServer, serverName } from "../../backend/src/infra/agent/claude/tools";

const exe = path.join(import.meta.dir, "../dist/bin/claude") + (process.platform === "win32" ? ".exe" : "");

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "tsumugi-fake-claude-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const allow: NonNullable<Options["canUseTool"]> = async () => ({ behavior: "allow" });

type Talk = { said: string[]; session: string; error?: unknown };

// texts を続けて送り、返った文と、セッションの ID を返す。途中で落ちたら、そのエラーも返す
async function talk(texts: string[], options: Options = {}): Promise<Talk> {
  const closed = Promise.withResolvers<void>();
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    for (const content of texts) yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
    await closed.promise;
  }
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const q = query({
    prompt: prompt(),
    options: { pathToClaudeCodeExecutable: exe, env, canUseTool: allow, ...options },
  });
  const said: string[] = [];
  let session = "";
  let left = texts.length;
  const read = (m: SDKMessage) => {
    session = m.session_id ?? session;
    if (m.type === "assistant") for (const c of m.message.content) if (c.type === "text") said.push(c.text);
    if (m.type === "result" && --left === 0) closed.resolve();
  };
  try {
    for await (const m of q) read(m);
  } catch (error) {
    return { said, session, error };
  } finally {
    closed.resolve();
  }
  return { said, session };
}

const tools = (handle: (args: Readonly<Record<string, string>>) => Promise<string>) => ({
  mcpServers: {
    [serverName]: mcpServer(
      [
        {
          name: "ws_echo",
          description: "",
          input: { text: { description: "", optional: false } },
          handle: async (args) => ({ text: await handle(args), isError: false }),
        },
      ],
      allow,
    ),
  },
});

test("道具を呼び、その答えを許可の答えと取り違えない", async () => {
  const echo = tools(async (args) => `${args["text"]} を受け付けました`);
  const { said } = await talk(['道具 ws_echo {"text":"許可"}', "許可をください"], echo);
  expect(said).toEqual(["道具の結果: 許可 を受け付けました", "許可されました"]);
});

test("道具の途中で届いた発言は、答え終わってから読む", async () => {
  const { said } = await talk(
    ['道具 ws_echo {"text":"a"}', "次"],
    tools(async () => "済み"),
  );
  expect(said).toEqual(["道具の結果: 済み", "受け取りました: 次"]);
});

test("続きから起動すると、同じセッションの前の発言を覚えている", async () => {
  const { session } = await talk(["こんにちは"]);
  const resumed = await talk(["前の発言は"], { resume: session });
  expect(resumed).toEqual({ said: ["前の発言: こんにちは"], session });
  expect((await talk(["前の発言は"])).said).toEqual(["前の発言: なし"]);
});

test("落ちると、途中までの文を残して SDK がエラーにする", async () => {
  const { said, error } = await talk(["落ちて"]);
  expect(said).toEqual(["途中まで"]);
  expect(String(error)).toContain("code 3");
});
