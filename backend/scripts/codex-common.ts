// Codex の確かめ(codex-probe.ts と codex-guard-smoke.ts)で共有する部品。本物の codex app-server の相手役と、利用者の枠を使わない偽の API。
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createInterface } from "node:readline";
import { zstdDecompressSync } from "node:zlib";
import { type GroupProcess, mergeEnv, spawnGroup } from "../src/infra/proc/proc";

export type Json = Record<string, unknown>;
type Tool = { readonly type: string; readonly name: string; readonly namespace: string | undefined };
// extra は exec_command に足す引数(shell、login など)。
export type Call = {
  readonly kind: "shell" | "patch" | "ws" | "ws-exec";
  readonly value: string;
  readonly extra?: Json;
};

// 道具を JavaScript から呼ぶ(code mode)モデルと、じかに呼ぶモデル。
export const modelNames = ["gpt-6.2-sol", "gpt-5.5"];
export const callTimeout = 30_000;
const turnTimeout = 60_000;

export const log: string[] = [];
export const results: { name: string; ok: boolean; detail: string }[] = [];

export function note(title: string, v: unknown): void {
  log.push(`## ${title}\n${typeof v === "string" ? v : JSON.stringify(v, null, 1)}`);
}

export function check(name: string, ok: boolean, detail = ""): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
}

export function record(v: unknown): Json {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {};
}

export async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks);
  return (req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(raw) : raw).toString("utf8");
}

export function listen(server: Server, at: number | string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    if (typeof at === "number") server.listen(at, "127.0.0.1", resolve);
    else server.listen(at, resolve);
  });
}

// toolItem は、要求に載っている道具に合う形で呼び出しを組む。合う道具が無ければ undefined。
// 道具が入れ子(namespace)の中にあれば、呼び出しにもその名前を付ける。
function toolItem(tools: readonly Tool[], call: Call, id: string): Json | undefined {
  const has = (name: string) => tools.find((t) => t.name === name);
  const fn = (name: string, args: Json) => ({
    type: "function_call",
    id: `fc_${id}`,
    call_id: id,
    name,
    namespace: has(name)?.namespace,
    arguments: JSON.stringify(args),
  });
  const custom = (name: string, input: string) => ({
    type: "custom_tool_call",
    id: `ct_${id}`,
    call_id: id,
    name,
    namespace: has(name)?.namespace,
    input,
  });
  const direct = (): Json | undefined => {
    if (call.kind === "ws") return has("ws_msg") && fn("ws_msg", { to: call.value });
    if (call.kind === "ws-exec") return has("ws_exec") && fn("ws_exec", { command: call.value });
    if (call.kind === "patch") {
      const t = has("apply_patch");
      if (t === undefined) return undefined;
      return t.type === "custom" ? custom(t.name, call.value) : fn(t.name, { input: call.value });
    }
    if (has("exec_command")) return fn("exec_command", { cmd: call.value, ...call.extra });
    if (has("shell_command")) return fn("shell_command", { command: call.value });
    if (has("shell")) return fn("shell", { command: ["/bin/sh", "-c", call.value] });
    return undefined;
  };
  const found = direct();
  if (found !== undefined) return found;
  // 道具を JavaScript から呼ぶ形(code mode)のモデル。中で呼べる道具の一覧も結果に残す
  if (has("exec")?.type !== "custom") return undefined;
  const js = {
    shell: `tools.exec_command(${JSON.stringify({ cmd: call.value, ...call.extra })})`,
    patch: `tools.apply_patch(${JSON.stringify(call.value)})`,
    ws: `tools.ws_msg({ to: ${JSON.stringify(call.value)} })`,
    "ws-exec": `tools.ws_exec({ command: ${JSON.stringify(call.value)} })`,
  }[call.kind];
  const names = `text(ALL_TOOLS.map((t) => t.name).join(","));`;
  return custom("exec", `${names}\ntry { text(JSON.stringify(await ${js})); } catch (e) { text(String(e)); }`);
}

// toolsOf は要求に載っている道具を集める。モデルによって、tools の欄か、input の中の項目の tools に載る。
// namespace の道具は、中の道具に開く。
function toolsOf(body: Json): Tool[] {
  const input = Array.isArray(body["input"]) ? body["input"] : [];
  const list = (v: unknown, namespace: string | undefined): Tool[] =>
    (Array.isArray(v) ? v.map(record) : []).flatMap((t) => {
      const name = String(t["name"] ?? t["type"]);
      return t["type"] === "namespace" ? list(t["tools"], name) : [{ type: String(t["type"]), name, namespace }];
    });
  return [body, ...input.map(record)].flatMap((x) => list(x["tools"], undefined));
}

// fakeApi は Responses API の代わり。発言の「CASE:<名前>」に決めた道具を 1 度だけ呼び、結果が届いたら終える。
export function fakeApi(cases: ReadonlyMap<string, Call>) {
  let requests = 0;
  const missing = new Set<string>();
  const outputs = new Map<string, string>(); // 名前ごとの、届いた道具の結果
  const server = createServer((req, res) => {
    void (async () => {
      const text = await bodyOf(req);
      if (req.method !== "POST" || !(req.url ?? "").includes("/responses")) {
        note(`偽の API: ${req.method} ${req.url}`, text.slice(0, 500));
        res.writeHead(404, { "content-type": "application/json" }).end("{}");
        return;
      }
      requests++;
      const body = record(JSON.parse(text));
      const tools = toolsOf(body);
      if (requests === 1) note("最初の要求", { ...body, instructions: undefined });
      const input = JSON.stringify(body["input"]);
      const name = [...input.matchAll(/CASE:([a-z-]+)/g)].at(-1)?.[1] ?? "";
      const call = cases.get(name);
      const id = `call_${name}`;
      const answered = input.includes(`"call_id":"${id}"`);
      let item: Json | undefined;
      if (call !== undefined && !answered) {
        item = toolItem(tools, call, id);
        if (item === undefined) missing.add(`${name}: ${tools.map((t) => t.name).join(",")}`);
      }
      if (answered) {
        const items = (Array.isArray(body["input"]) ? body["input"] : []).map(record);
        const own = items.filter((x) => x["call_id"] === id);
        outputs.set(name, JSON.stringify(own.filter((x) => x["output"] !== undefined).map((x) => x["output"])));
        note(`道具の結果 ${name}`, own);
      }
      item ??= {
        type: "message",
        id: `msg_${requests}`,
        role: "assistant",
        content: [{ type: "output_text", text: "done", annotations: [] }],
      };
      const rid = `resp_${requests}`;
      const usage = {
        input_tokens: 10,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 1,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 11,
      };
      const events: Json[] = [
        { type: "response.created", response: { id: rid } },
        { type: "response.output_item.added", output_index: 0, item },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { id: rid, usage } },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const e of events) res.write(`event: ${String(e["type"])}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    })().catch((e: unknown) => {
      note("偽の API の失敗", String(e));
      res.destroy();
    });
  });
  return { server, missing, outputs };
}

// App は codex app-server 1 つと JSON-RPC で話す。
export class App {
  readonly calls: string[] = []; // 届いた道具の呼び出し(ws_msg の to)
  readonly approvals: string[] = []; // 届いた許可確認の種類
  readonly notes: { method: string; params: Json }[] = [];
  readonly #p: GroupProcess;
  readonly #waits = new Map<number, (r: Json) => void>();
  #id = 0;
  #wake: () => void = () => {};

  constructor(args: readonly string[], cwd: string, env: Record<string, string>) {
    this.#p = spawnGroup("codex", ["app-server", ...args], { cwd, env: mergeEnv(env) });
    createInterface({ input: this.#p.stdout }).on("line", (line) => this.#read(line));
    createInterface({ input: this.#p.stderr }).on("line", (line) => log.push(`[stderr] ${line}`));
  }

  #send(v: Json): void {
    this.#p.stdin.write(`${JSON.stringify(v)}\n`);
  }

  #read(line: string): void {
    let m: Json;
    try {
      m = record(JSON.parse(line));
    } catch {
      return;
    }
    const method = m["method"];
    if (typeof method !== "string") {
      this.#waits.get(Number(m["id"]))?.(m);
      return;
    }
    const params = record(m["params"]);
    log.push(`[${method}] ${JSON.stringify(params).slice(0, 1500)}`);
    if (m["id"] === undefined) {
      this.notes.push({ method, params });
      this.#wake();
      return;
    }
    if (method === "item/tool/call") {
      this.calls.push(String(record(params["arguments"])["to"]));
      this.#send({ id: m["id"], result: { contentItems: [{ type: "inputText", text: "ok" }], success: true } });
      return;
    }
    this.approvals.push(method);
    if (method.endsWith("/requestApproval") && method !== "item/permissions/requestApproval") {
      this.#send({ id: m["id"], result: { decision: "decline" } });
    } else {
      this.#send({ id: m["id"], error: { code: -32601, message: "probe" } });
    }
  }

  async request(method: string, params: unknown): Promise<Json> {
    const id = ++this.#id;
    const r = await new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} の返事がありません`)), callTimeout);
      this.#waits.set(id, (v) => {
        clearTimeout(timer);
        resolve(v);
      });
      this.#send({ id, method, params });
    });
    this.#waits.delete(id);
    if (r["error"] !== undefined) throw new Error(`${method}: ${JSON.stringify(r["error"])}`);
    return record(r["result"]);
  }

  async init(): Promise<void> {
    await this.request("initialize", {
      clientInfo: { name: "tsumugi-probe", version: "0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    this.#send({ method: "initialized" });
  }

  // turn は 1 つのターンを流し、終わりの状態を返す。
  async turn(threadId: string, name: string, extra: Json = {}): Promise<{ id: string; status: string }> {
    const input = [{ type: "text", text: `CASE:${name}`, text_elements: [] }];
    const started = await this.request("turn/start", { threadId, input, ...extra });
    const id = String(record(started["turn"])["id"]);
    const end = Date.now() + turnTimeout;
    for (;;) {
      const done = this.notes.find((n) => n.method === "turn/completed" && record(n.params["turn"])["id"] === id);
      if (done !== undefined) return { id, status: String(record(done.params["turn"])["status"]) };
      if (Date.now() > end) throw new Error(`${name}: ターンが終わりません`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  stop(): void {
    this.#p.kill("SIGKILL");
  }
}
