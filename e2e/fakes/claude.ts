// 偽の claude コマンド。bun build --compile で実行ファイルにする。Agent SDK と標準入出力で話し、受け取った文をそのまま返す。
// 本物と同じく、1 つの発言に答え終わってから次の発言を読む。文に次の言葉があれば、決まったことをしてから返す(上から順に見る)。
//   道具 <名前> <引数>  アプリの道具(MCP)を呼び、結果を返す。引数は URL の検索と同じ形(JSON だと、macOS の入力欄が引用符を変えることがある)
//   落ちて              途中まで答え、ターンを終えずに落ちる
//   前の発言            このセッションで 1 つ前に受け取った文を返す
//   許可                許可を求め、答えを待ってから結果を返す
//   合図                ホームに signal というファイルができるまで返事を待つ
import type {
  SDKAssistantMessage,
  SDKControlInitializeResponse,
  SDKControlRequest,
  SDKControlResponse,
  SDKResultSuccess,
  SDKSystemMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { testedVersion } from "../../backend/src/infra/agent/claude/version";

// 標準出力に書く行。SDK の型のうち、アプリが読む項目だけを書く(使用量などは省く)
type Message = SDKAssistantMessage["message"];
type Body =
  | (Pick<SDKAssistantMessage, "type" | "parent_tool_use_id"> & {
      message: Pick<Message, "id" | "type" | "role" | "content">;
    })
  | Pick<SDKUserMessage, "type" | "parent_tool_use_id" | "message">
  | Pick<SDKSystemMessage, "type" | "subtype">
  | Pick<SDKResultSuccess, "type" | "subtype" | "is_error" | "result">;
type Initialized = Pick<
  SDKControlInitializeResponse,
  "commands" | "models" | "hook_on_failure_supported" | "settings_applied"
>;
type Answer = Record<string, unknown>;
type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

if (process.argv.includes("--version")) {
  console.log(`${testedVersion} (Claude Code)`);
  process.exit(0);
}

// 続きから起動されたら、本物と同じく同じセッションを名乗る
const resume = "--resume=";
const session_id = process.argv.find((arg) => arg.startsWith(resume))?.slice(resume.length) ?? crypto.randomUUID();
// セッションで受け取った文。本物と同じくホームに残し、続きから起動されたら思い出す
const memory = path.join(homedir(), "fake-claude", `${session_id}.json`);

function write(line: object): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

const send = (body: Body) => write({ session_id, uuid: crypto.randomUUID(), ...body });

// 答えを待っている要求(request_id → 受け取り)
const waiting = new Map<string, (answer: Answer) => void>();

// アプリに頼み、その request_id の答えが届くまで待つ
function ask(request: SDKControlRequest["request"]): Promise<Answer> {
  const request_id = crypto.randomUUID();
  const answer = new Promise<Answer>((resolve) => waiting.set(request_id, resolve));
  write({ type: "control_request", request_id, request } satisfies SDKControlRequest);
  return answer;
}

function onResponse({ response }: SDKControlResponse): void {
  const resolve = waiting.get(response.request_id);
  // 中断で待つのをやめた要求の答えは、遅れて届くことがあるので捨てる
  if (resolve === undefined) return; //x
  waiting.delete(response.request_id);
  if (response.subtype === "error") throw new Error(`アプリが要求を断りました: ${response.error}`);
  resolve(response.response ?? {});
}

function say(...content: Message["content"]): void {
  send({
    type: "assistant",
    parent_tool_use_id: null,
    message: { id: crypto.randomUUID(), type: "message", role: "assistant", content },
  });
}

const sayText = (text: string) => say({ type: "text", text, citations: null });

const endTurn = () => send({ type: "result", subtype: "success", is_error: false, result: "" });

// 本物と同じ順で道具を呼ぶ: 呼ぶことを伝える → MCP で頼む → 結果を伝える
async function callTool(name: string, args: Answer): Promise<string> {
  const server_name = "tsumugi";
  const id = crypto.randomUUID();
  say({ type: "tool_use", id, name: `mcp__${server_name}__${name}`, input: args });
  const message = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } as const;
  const answer = await ask({ subtype: "mcp_message", server_name, message });
  const { result, error } = answer["mcp_response"] as { result?: ToolResult; error?: { message: string } };
  if (result === undefined) throw new Error(`道具 ${name} を呼べません: ${error?.message}`);
  const text = result.content.map((c) => c.text).join("");
  const content = [{ type: "tool_result" as const, tool_use_id: id, content: text, is_error: result.isError ?? false }];
  send({ type: "user", parent_tool_use_id: null, message: { role: "user", content } });
  return text;
}

async function answerTo(text: string, previous: string | undefined, signal: AbortSignal): Promise<string> {
  const call = /道具 (\w+) (\S+)/.exec(text);
  if (call !== null) return `道具の結果: ${await callTool(call[1], Object.fromEntries(new URLSearchParams(call[2])))}`;
  if (text.includes("落ちて")) {
    sayText("途中まで");
    process.stderr.write("偽の claude が落ちました\n");
    // 書いた分が届いてから落ちる
    await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
    process.exit(3);
  }
  if (text.includes("前の発言")) return `前の発言: ${previous ?? "なし"}`;
  if (text.includes("許可")) {
    const { behavior } = await ask({
      subtype: "can_use_tool",
      tool_name: "Bash",
      input: { command: "echo こんにちは" },
      tool_use_id: crypto.randomUUID(),
    });
    return behavior === "allow" ? "許可されました" : "拒否されました";
  }
  if (text.includes("合図")) {
    while (!signal.aborted && !existsSync(path.join(homedir(), "signal"))) await Bun.sleep(50);
  }
  return `受け取りました: ${text}`;
}

let interrupt = () => {};

async function runTurn({ message: { content } }: SDKUserMessage): Promise<void> {
  const text = typeof content === "string" ? content : content.map((c) => (c.type === "text" ? c.text : "")).join("");
  const heard = existsSync(memory) ? (JSON.parse(readFileSync(memory, "utf8")) as string[]) : [];
  mkdirSync(path.dirname(memory), { recursive: true });
  writeFileSync(memory, JSON.stringify([...heard, text]));
  send({ type: "system", subtype: "init" });

  const stop = new AbortController();
  const interrupted = new Promise<undefined>((resolve) => {
    interrupt = () => {
      waiting.clear();
      stop.abort();
      resolve(undefined);
    };
  });
  const answer = await Promise.race([answerTo(text, heard.at(-1), stop.signal), interrupted]);
  if (answer !== undefined) sayText(answer);
  endTurn();
}

let turns = Promise.resolve();

function onLine(line: SDKUserMessage | SDKControlRequest | SDKControlResponse): void {
  switch (line.type) {
    case "control_request": {
      const { request_id, request } = line;
      // settings_applied が無いと、SDK は設定(ガードとサンドボックス)が届いていないとみなして止める
      const initialized: Initialized = {
        commands: [],
        models: [],
        hook_on_failure_supported: true,
        settings_applied: true,
      };
      const response = request.subtype === "initialize" ? initialized : {};
      write({
        type: "control_response",
        response: { subtype: "success", request_id, response },
      } satisfies SDKControlResponse);
      if (request.subtype === "interrupt") interrupt();
      return;
    }
    case "control_response":
      onResponse(line);
      return;
    case "user":
      turns = turns.then(() => runTurn(line));
      return;
    default:
      line satisfies never;
  }
}

let rest = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  const lines = (rest + chunk).split("\n");
  rest = lines.pop() ?? "";
  for (const line of lines) if (line !== "") onLine(JSON.parse(line) as Parameters<typeof onLine>[0]);
});
process.stdin.on("end", () => process.exit(0));
