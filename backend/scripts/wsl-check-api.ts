// wsl-check を CI で本物の claude と bubblewrap を使って確かめるための、偽の Messages API。モデルの代わりに、頼まれた道具を 1 回だけ呼ぶ。
// 使い方: bun wsl-check-api.ts <ポートを書くファイル>。claude には ANTHROPIC_BASE_URL で渡す。
import { writeFileSync } from "node:fs";

type Block = { type: string; text?: string; content?: string | Block[] };
type Body = { model: string; tools?: { name: string }[]; messages: { role: string; content: string | Block[] }[] };

function blocks(content: string | Block[] | undefined): Block[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
}

function reply(body: Body): object {
  const last = blocks(body.messages.findLast((m) => m.role === "user")?.content);
  const result = last.find((b) => b.type === "tool_result");
  if (result !== undefined) {
    const text = blocks(result.content).map((b) => b.text ?? "");
    return { type: "text", text: `結果: ${text.join("\n").slice(0, 8000)}` };
  }
  const text = last.map((b) => b.text ?? "").join("\n");
  const has = (name: string) => body.tools?.some((t) => t.name === name) === true;
  const use = (name: string, input: object) => ({ type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name, input });
  const command = /`(.*?)` をそのまま実行して/.exec(text)?.[1];
  if (command !== undefined && has("Bash")) return use("Bash", { command, description: "check", timeout: 170_000 });
  const file = /Read ツールで (.*?) を読んで/.exec(text)?.[1];
  if (file !== undefined && has("Read")) return use("Read", { file_path: file });
  return { type: "text", text: "ok" };
}

function stream(model: string, block: object): Response {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const tool = "input" in block;
  const start = tool ? { ...block, input: {} } : { type: "text", text: "" };
  const delta = tool
    ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
    : { type: "text_delta", text: "text" in block ? block.text : "" };
  const message = { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model, content: [], usage };
  const events = [
    { type: "message_start", message: { ...message, stop_reason: null, stop_sequence: null } },
    { type: "content_block_start", index: 0, content_block: start },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage },
    { type: "message_stop" },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/v1/messages/count_tokens") return Response.json({ input_tokens: 1 });
    if (pathname !== "/v1/messages") return Response.json({}, { status: 404 });
    const body = (await req.json()) as Body;
    return stream(body.model, reply(body));
  },
});
writeFileSync(process.argv[2] ?? "", `${server.port}`);
