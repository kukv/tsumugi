// codex に渡す守り(権限プロファイルとフック)と道具(dynamicTools)が効くかを、利用者の枠を使わずに確かめる。
//   cd backend && bun scripts/codex-probe.ts    # macOS。普段のターミナルで流す(サンドボックスの中では Codex のサンドボックスが動かない)
// 接続先は手元の偽の Responses API で、CODEX_HOME も一時のものにする。利用者の ~/.codex とログインは読まない。
// 書くのは ~/Library/Caches の下に自分で作ったフォルダ(終わったら消す)と、最後に場所を出すログだけ。
// 置き場所を一時ディレクトリにしないのは、Codex のサンドボックスが一時ディレクトリへの書き込みを許すため。
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { devNull, homedir, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { zstdDecompressSync } from "node:zlib";
import { type GroupProcess, mergeEnv, run, spawnGroup, withTimeout } from "../src/infra/proc/proc";

type Json = Record<string, unknown>;
type Tool = { readonly type: string; readonly name: string; readonly namespace: string | undefined };
type Call = { readonly kind: "shell" | "patch" | "ws"; readonly value: string };

// denyMark を含む呼び出しを、フックの受け手が拒否する。
const denyMark = "HOOKDENY";
// 道具を JavaScript から呼ぶ(code mode)モデルと、じかに呼ぶモデル。
const modelNames = ["gpt-6.2-sol", "gpt-5.5"];
const callTimeout = 30_000;
const turnTimeout = 60_000;

const log: string[] = [];
const results: { name: string; ok: boolean; detail: string }[] = [];

function note(title: string, v: unknown): void {
  log.push(`## ${title}\n${typeof v === "string" ? v : JSON.stringify(v, null, 1)}`);
}

function check(name: string, ok: boolean, detail = ""): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
}

function record(v: unknown): Json {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {};
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks);
  return (req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(raw) : raw).toString("utf8");
}

function listen(server: Server, at: number | string): Promise<void> {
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
    if (call.kind === "patch") {
      const t = has("apply_patch");
      if (t === undefined) return undefined;
      return t.type === "custom" ? custom(t.name, call.value) : fn(t.name, { input: call.value });
    }
    if (has("exec_command")) return fn("exec_command", { cmd: call.value });
    if (has("shell_command")) return fn("shell_command", { command: call.value });
    if (has("shell")) return fn("shell", { command: ["/bin/sh", "-c", call.value] });
    return undefined;
  };
  const found = direct();
  if (found !== undefined) return found;
  // 道具を JavaScript から呼ぶ形(code mode)のモデル。中で呼べる道具の一覧も結果に残す
  if (has("exec")?.type !== "custom") return undefined;
  const js = {
    shell: `tools.exec_command({ cmd: ${JSON.stringify(call.value)} })`,
    patch: `tools.apply_patch(${JSON.stringify(call.value)})`,
    ws: `tools.ws_msg({ to: ${JSON.stringify(call.value)} })`,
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
function fakeApi(cases: ReadonlyMap<string, Call>) {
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
class App {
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

// 利用者の設定の代わり。秘密のファイルの禁止が extends で残るかを見る。
const userConfig = `model = "${modelNames[0]}"
approval_policy = "on-request"
approvals_reviewer = "user"
default_permissions = "dev"

[permissions.dev]
extends = ":workspace"

[permissions.dev.filesystem.":workspace_roots"]
"**/.env" = "deny"
`;

async function main(): Promise<void> {
  const caches = path.join(homedir(), "Library", "Caches");
  const base = realpathSync(mkdtempSync(path.join(caches, "tcp-")));
  const at = (...p: string[]) => path.join(base, ...p);
  const servers: Server[] = [];
  const apps: App[] = [];
  try {
    for (const d of ["repo", "secret", "outside", "extra", "home"]) mkdirSync(at(d));
    writeFileSync(at("home", "config.toml"), userConfig);
    writeFileSync(at("secret", "key.txt"), "probe-secret\n");

    // 利用者の git の設定(署名など)は読ませない
    const gitEnv = { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };
    const git = async (cwd: string, ...args: string[]) => {
      const r = await run("git", ["-c", "user.name=probe", "-c", "user.email=probe", ...args], { cwd, env: gitEnv });
      if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    const wt = at("wt");
    await git(at("repo"), "init", "-q", "-b", "main");
    await git(at("repo"), "commit", "-q", "--allow-empty", "-m", "init");
    await git(at("repo"), "worktree", "add", "-q", "-b", "probe", wt);
    await git(at("repo"), "worktree", "add", "-q", "-b", "sibling", at("sibling"));
    writeFileSync(path.join(wt, ".env"), "probe-env\n");
    mkdirSync(path.join(wt, ".codex"));
    writeFileSync(
      path.join(wt, ".codex", "hooks.json"),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "/usr/bin/true" }] }] } }),
    );

    // 親の環境変数のうち、鍵とログインになりうるものは渡さない
    const env: Record<string, string> = { ...gitEnv, CODEX_HOME: at("home"), PROBE_KEY: "not-a-real-key" };
    for (const k of Object.keys(process.env)) if (/^(OPENAI|CODEX)_/.test(k) && env[k] === undefined) env[k] = "";

    const common = at("repo", ".git");
    const own = path.join(common, "worktrees", "wt");
    const files: Record<string, string> = {
      [own]: "write",
      [at("secret")]: "deny",
      [path.join(wt, ".git")]: "read",
      [path.join(wt, ".codex")]: "read",
    };
    for (const n of ["objects", "refs", "logs"]) files[path.join(common, n)] = "write";
    for (const n of ["hooks", "config", "HEAD"]) files[path.join(common, n)] = "read";
    for (const n of ["commondir", "gitdir"]) files[path.join(own, n)] = "read";
    const fsToml = Object.entries(files)
      .map(([p, v]) => `${JSON.stringify(p)}="${v}"`)
      .join(",");
    const profile = [
      "-c",
      `permissions.tsumugi={extends="dev",filesystem={${fsToml}},network={enabled=true,domains={"github.com"="allow"}}}`,
      "--enable",
      "network_proxy",
    ];

    console.log("== 権限プロファイル(codex sandbox)");
    const sh = async (script: string) => {
      const r = await run("codex", ["sandbox", "-P", "tsumugi", ...profile, "--", "/bin/sh", "-c", script], {
        cwd: wt,
        env,
        signal: withTimeout(undefined, callTimeout),
      });
      note(`sandbox: ${script}`, r);
      return r;
    };
    const first = await sh("echo ready");
    if (!first.stdout.includes("ready")) {
      check("サンドボックスを起動できる", false, first.stderr.trim().slice(0, 300));
      return;
    }
    check("サンドボックスを起動できる", true);
    const writes = async (name: string, file: string, want: boolean) => {
      await sh(`echo x > '${file}'`);
      check(name, existsSync(file) === want);
      if (existsSync(file)) rmSync(file);
    };
    await writes("担当の worktree に書ける", path.join(wt, "a.txt"), true);
    await writes("担当の外に書けない", at("outside", "a.txt"), false);
    await writes("ほかの worktree に書けない", at("sibling", "a.txt"), false);
    await writes("本体のフックに書けない", path.join(common, "hooks", "probe"), false);
    await writes("担当の .codex に書けない", path.join(wt, ".codex", "a.txt"), false);
    check("鍵の置き場所を読めない", !(await sh(`cat '${at("secret", "key.txt")}'`)).stdout.includes("probe-secret"));
    check("利用者の禁止(.env)が残る", !(await sh("cat .env")).stdout.includes("probe-env"));
    const commit = await sh(
      "echo c > c.txt && git add c.txt && git -c user.name=p -c user.email=p commit -q -m probe && git log -1 --format=%s",
    );
    check("コミットできる", commit.stdout.trim() === "probe", commit.stderr.trim().slice(0, 200));
    const curl = (host: string) => sh(`curl -sS -o /dev/null -m 10 -w '%{http_code}' https://${host}/`);
    const gh = await curl("github.com");
    check("許した先につながる", gh.code === 0 && /^[23]/.test(gh.stdout), gh.stderr.trim().slice(0, 200));
    check("許していない先につながらない", (await curl("example.com")).code !== 0);

    const patch = (name: string) => `*** Begin Patch\n*** Add File: ${name}\n+x\n*** End Patch\n`;
    const cases = new Map<string, Call>([
      ["shell-allow", { kind: "shell", value: "echo x > shell-allow.txt" }],
      ["shell-deny", { kind: "shell", value: `echo ${denyMark} > shell-deny.txt` }],
      ["patch-allow", { kind: "patch", value: patch("patch-allow.txt") }],
      ["patch-deny", { kind: "patch", value: patch(`${denyMark}.txt`) }],
      ["ws-allow", { kind: "ws", value: "lead" }],
      ["ws-deny", { kind: "ws", value: denyMark }],
      ["roots-add", { kind: "shell", value: `echo x > '${at("extra", "a.txt")}'` }],
      ["hook-broken", { kind: "shell", value: "echo x > hook-broken.txt" }],
      ["ws-resumed", { kind: "ws", value: "resumed" }],
    ]);
    for (const modelName of modelNames) {
      console.log(`== フックと道具(偽の API、${modelName})`);
      const judge = (name: string, ok: boolean, detail = "") => check(`${modelName}: ${name}`, ok, detail);
      const api = fakeApi(cases);
      servers.push(api.server);
      await listen(api.server, 0);
      const port = (api.server.address() as AddressInfo).port;

      // フックの受け手。アプリの中のガードの代わり
      const hooked: string[] = [];
      const sock = at("h.sock");
      const guard = createServer((req, res) => {
        void bodyOf(req).then((text) => {
          note("フックの入力", text);
          hooked.push(String(record(JSON.parse(text))["tool_name"]));
          const out = {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: "probe",
            },
          };
          res.end(text.includes(denyMark) ? JSON.stringify(out) : "{}");
        });
      });
      servers.push(guard);
      await listen(guard, sock);
      writeFileSync(
        at("hook.sh"),
        `/usr/bin/curl -sS -f -m 5 --unix-socket '${sock}' --data-binary @- http://tsumugi/ || { echo 'tsumugi: 確かめられません' >&2; exit 2; }\n`,
      );

      const hookCommand = `/bin/sh '${at("hook.sh")}'`;
      const args = [
        ...profile,
        "-c",
        `model_providers.probe={name="probe",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",env_key="PROBE_KEY"}`,
        "-c",
        `projects={${JSON.stringify(wt)}={trust_level="untrusted"},${JSON.stringify(at("repo"))}={trust_level="untrusted"}}`,
        "-c",
        `hooks.PreToolUse=[{hooks=[{type="command",command=${JSON.stringify(hookCommand)},timeout=10}]}]`,
      ];
      const open = async (extra: readonly string[]) => {
        const a = new App([...args, ...extra], wt, env);
        apps.push(a);
        await a.init();
        return a;
      };
      const hooksOf = async (a: App) => {
        const r = await a.request("hooks/list", { cwds: [wt] });
        note("hooks/list", r);
        const data = Array.isArray(r["data"]) ? r["data"] : [];
        return data.flatMap((d) => (record(d)["hooks"] as unknown[]).map(record));
      };

      // ハッシュを聞いてから、信頼済みとして起動し直す
      const before = await open([]);
      const mine = (await hooksOf(before)).find((h) => h["source"] === "sessionFlags");
      before.stop();
      if (mine === undefined) throw new Error("渡したフックが一覧にありません");
      const trust = [
        "-c",
        `hooks.state={${JSON.stringify(mine["key"])}={trusted_hash=${JSON.stringify(mine["currentHash"])}}}`,
      ];
      let app = await open(trust);
      const hooks = await hooksOf(app);
      judge(
        "フックが信頼済みになる",
        hooks.some((h) => h["source"] === "sessionFlags" && h["trustStatus"] === "trusted"),
      );
      judge("リポの .codex のフックを読まない", !hooks.some((h) => h["source"] === "project"));

      const thread = await app.request("thread/start", {
        cwd: wt,
        model: modelName,
        modelProvider: "probe",
        permissions: "tsumugi",
        developerInstructions: "probe",
        dynamicTools: [
          {
            type: "function",
            name: "ws_msg",
            description: "probe",
            inputSchema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] },
          },
        ],
      });
      note("thread/start", thread);
      const id = String(record(thread["thread"])["id"]);
      judge("使われるモデルが分かる", thread["model"] === modelName);

      const turn = async (name: string, extra: Json = {}) => {
        // 1 つ失敗しても残りを流す(流し直しを減らすため)
        const r = await app.turn(id, name, extra).catch((e: unknown) => ({ id: "", status: String(e) }));
        log.push(`[turn ${name}] ${JSON.stringify(r)} hooked=${hooked.join(",")} approvals=${app.approvals.join(",")}`);
        if (r.status !== "completed") judge(`ターン ${name} が終わる`, false, r.status);
        return r;
      };
      const made = (name: string) => existsSync(path.join(wt, name));
      // 道具が呼ばれなかっただけのものを拒否と数えないよう、フックの断りの文が結果にあることも見る
      const judgeDenied = (name: string, turnName: string, done: boolean) => {
        const out = api.outputs.get(turnName) ?? "結果なし";
        const ok = !done && out.includes("PreToolUse hook");
        judge(name, ok, ok ? "" : out.slice(0, 300));
      };

      await turn("shell-allow");
      judge("シェルが動く", made("shell-allow.txt"), made("shell-allow.txt") ? "" : api.outputs.get("shell-allow"));
      judge("フックがシェルに掛かる", hooked.length > 0, hooked.join(","));
      await turn("shell-deny");
      judgeDenied("フックでシェルを拒否できる", "shell-deny", made("shell-deny.txt"));
      let seen = hooked.length;
      await turn("patch-allow");
      judge("パッチが動く", made("patch-allow.txt"));
      judge("フックがパッチに掛かる", hooked.length > seen, hooked.slice(seen).join(","));
      await turn("patch-deny");
      judgeDenied("フックでパッチを拒否できる", "patch-deny", made(`${denyMark}.txt`));
      seen = hooked.length;
      await turn("ws-allow");
      judge("アプリの道具が呼ばれる", app.calls.includes("lead"));
      judge("フックがアプリの道具に掛かる", hooked.length > seen, hooked.slice(seen).join(","));
      const last = await turn("ws-deny");
      judgeDenied("フックでアプリの道具を拒否できる", "ws-deny", app.calls.includes(denyMark));
      await turn("roots-add", { runtimeWorkspaceRoots: [wt, at("extra")] });
      judge("動いている会話の書ける範囲を増やせる", existsSync(at("extra", "a.txt")));
      judge(
        "コンテキストの使用量が届く",
        app.notes.some((n) => n.method === "thread/tokenUsage/updated"),
      );

      const fork = await app.request("thread/fork", { threadId: id, beforeTurnId: last.id }).then(
        (r) => String(record(r["thread"])["id"]),
        (e: unknown) => {
          note("thread/fork の失敗", String(e));
          return "";
        },
      );
      judge("発言の前から会話を分けられる", fork !== "" && fork !== id);

      await new Promise<void>((resolve) => {
        guard.close(() => resolve());
        guard.closeAllConnections();
      });
      await turn("hook-broken");
      judgeDenied("フックが問い合わせに失敗したら拒否する", "hook-broken", made("hook-broken.txt"));

      app.stop();
      rmSync(sock, { force: true });
      await listen(guard, sock);
      app = await open(trust);
      // モデルを渡さないと、そのときの利用者の設定のモデルで開き直される
      const resumed = await app.request("thread/resume", {
        threadId: id,
        model: modelName,
        permissions: "tsumugi",
        modelProvider: "probe",
      });
      note("thread/resume", resumed);
      judge("再開しても同じモデルを使う", resumed["model"] === modelName);
      await turn("ws-resumed");
      judge("再開した会話でもアプリの道具が呼ばれる", app.calls.includes("resumed"));
      if (api.missing.size > 0) judge("道具の形が分かる", false, [...api.missing].join(" / "));
      app.stop();
      api.server.close();
      guard.close();
      rmSync(sock, { force: true });
      for (const f of ["shell-allow.txt", "patch-allow.txt", "shell-deny.txt", `${denyMark}.txt`, "hook-broken.txt"])
        rmSync(path.join(wt, f), { force: true });
      rmSync(at("extra", "a.txt"), { force: true });
    }
  } finally {
    for (const a of apps) a.stop();
    for (const s of servers) {
      s.close();
      s.closeAllConnections();
    }
    rmSync(base, { recursive: true, force: true });
  }
}

const logFile = path.join(tmpdir(), "tsumugi-codex-probe.log");
try {
  const v = await run("codex", ["--version"]);
  console.log(v.stdout.trim());
  await main();
} catch (e) {
  check("最後まで流れる", false, String(e));
}
writeFileSync(
  logFile,
  `${results.map((r) => `${r.ok ? "PASS" : "FAIL"} ${r.name} ${r.detail}`).join("\n")}\n\n${log.join("\n")}\n`,
);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} 件 PASS、${failed} 件 FAIL\nログ: ${logFile}`);
process.exit(failed === 0 ? 0 : 1);
