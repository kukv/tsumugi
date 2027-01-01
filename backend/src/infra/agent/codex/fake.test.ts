// 偽の codex app-server(テストを持たない)。プロセスを起こさず、標準入出力の行だけをまねる。
import { PassThrough } from "node:stream";
import type { StartOptions } from "../../../app/session/cli";
import type { Denied, LaunchGuard, OpenGuard } from "./guard";
import { type Obj, obj, str } from "./json";
import type { Spawner } from "./launch";
import type { Spawned } from "./server";

// Refusal は要求を断る返事。
export class Refusal extends Error {}

type Handler = (params: Obj, s: FakeServer) => Obj;

export type Received = { readonly server: FakeServer; readonly method: string; readonly params: Obj };

// 開いた守り。deny は、フックが道具を断ったことにする。
type FakeGuard = { readonly opts: StartOptions; closed: boolean; deny: (d: Denied) => void };

export const threadID = "th-1";

// FakeCodex は起こされた偽の app-server の全部。on で返事を差し替える。
export class FakeCodex {
  readonly servers: FakeServer[] = [];
  readonly received: Received[] = [];
  readonly guards: FakeGuard[] = [];
  turns = 0;
  #wake: (() => void)[] = [];
  readonly #handlers: Record<string, Handler> = {
    initialize: () => ({}),
    "account/read": () => ({ account: { type: "chatgpt" }, requiresOpenaiAuth: true }),
    "hooks/list": (_, s) => ({ data: [{ hooks: [hookRow(s.args.includes("trust"))] }] }),
    "skills/extraRoots/set": () => ({}),
    "skills/list": () => ({
      data: [{ skills: [{ name: "agent-rules", description: "決まり", path: "/skills/agent-rules", enabled: true }] }],
    }),
    "model/list": () => ({
      data: [
        {
          model: "gpt-6.2-sol",
          displayName: "GPT-6.2 Sol",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
        },
      ],
    }),
    "config/read": () => ({ config: { model: "gpt-5.5", model_provider: "openai" } }),
    "thread/start": () => ({ thread: { id: threadID }, model: "gpt-6.2-sol", reasoningEffort: null }),
    "thread/resume": (p) => ({ thread: { id: p["threadId"] }, model: p["model"], reasoningEffort: null }),
    "thread/settings/update": () => ({}),
    "thread/revert": () => ({}),
    "thread/compact/start": () => ({}),
    "thread/backgroundTerminals/list": () => ({ data: [] }),
    "turn/start": (p, s) => {
      const id = this.begin(s);
      s.item("completed", id, { type: "userMessage", id: `u-${id}`, clientId: p["clientUserMessageId"] });
      return { turn: { id } };
    },
    "turn/steer": (p) => ({ turnId: p["expectedTurnId"] }),
    "turn/interrupt": (p, s) => {
      s.end(str(p["turnId"]), { status: "interrupted" });
      return {};
    },
  };

  // spawn は本物の spawnGroup の代わりに渡す。
  readonly spawn: Spawner = (_cmd, args) => {
    const s = new FakeServer(this, args);
    this.servers.push(s);
    return s;
  };

  // openGuard は、フックを信頼済みにする引数が trust だけの守りを開く。
  readonly openGuard: OpenGuard = (opts) => {
    const row: FakeGuard = { opts, closed: false, deny: () => {} };
    this.guards.push(row);
    const guard: LaunchGuard = {
      args: ["guard"],
      profile: "tsumugi",
      trustArgs: () => ["trust"],
      onDenied: (listener) => {
        row.deny = listener;
      },
      close: () => {
        row.closed = true;
        return Promise.resolve();
      },
    };
    return Promise.resolve(guard);
  };

  get last(): FakeServer {
    const s = this.servers.at(-1);
    if (s === undefined) throw new Error("まだ起こされていない");
    return s;
  }

  on(method: string, h: Handler): void {
    this.#handlers[method] = h;
  }

  params(method: string): Obj[] {
    return this.received.filter((r) => r.method === method).map((r) => r.params);
  }

  // got は method の要求が n 回届くまで待ち、n 回目の中身を返す。
  async got(method: string, n = 1): Promise<Obj> {
    for (;;) {
      const p = this.params(method)[n - 1];
      if (p !== undefined) return p;
      await new Promise<void>((r) => this.#wake.push(r));
    }
  }

  // begin はターンを始め、ID を返す。
  begin(s: FakeServer): string {
    const id = `turn-${++this.turns}`;
    s.notify("turn/started", { threadId: threadID, turn: { id } });
    return id;
  }

  handle(s: FakeServer, m: Obj): void {
    const method = str(m["method"]);
    const params = obj(m["params"]);
    // method が空なら、こちらの要求への返事
    this.received.push({ server: s, method: method === "" ? "response" : method, params: method === "" ? m : params });
    for (const w of this.#wake.splice(0)) w();
    if (method === "" || m["id"] === undefined) return;
    const h = this.#handlers[method];
    try {
      if (h === undefined) throw new Refusal(`unknown ${method}`);
      s.write({ id: m["id"], result: h(params, s) });
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      s.write({ id: m["id"], error: { code: -32600, message: e.message } });
    }
  }
}

function hookRow(trusted: boolean): Obj {
  return {
    key: "k",
    source: "sessionFlags",
    currentHash: "sha256:1",
    trustStatus: trusted ? "trusted" : "untrusted",
    enabled: true,
  };
}

// FakeServer は 1 つの偽の app-server。stdin が閉じたら 0 で終わる。
export class FakeServer implements Spawned {
  readonly pid = 1;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly args: readonly string[];
  exitCode: number | null = null;
  #onExit: (() => void)[] = [];

  constructor(codex: FakeCodex, args: readonly string[]) {
    this.args = args;
    let rest = "";
    this.stdin.on("data", (b: Buffer) => {
      const lines = (rest + b.toString("utf8")).split("\n");
      rest = lines.pop() ?? "";
      for (const l of lines) codex.handle(this, obj(JSON.parse(l)));
    });
    this.stdin.on("end", () => this.exit(0));
  }

  write(m: Obj): void {
    if (this.exitCode === null) this.stdout.write(`${JSON.stringify(m)}\n`);
  }

  notify(method: string, params: Obj): void {
    this.write({ method, params });
  }

  ask(id: number, method: string, params: Obj): void {
    this.write({ id, method, params });
  }

  item(phase: "started" | "completed", turnId: string, item: Obj): void {
    this.notify(`item/${phase}`, { threadId: threadID, turnId, item });
  }

  end(id: string, turn: Obj = { status: "completed" }): void {
    this.notify("turn/completed", { threadId: threadID, turn: { id, ...turn } });
  }

  exit(code: number): void {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.stdout.end();
    this.stderr.end();
    // 読み手が無くても閉じるように、残りを流す
    this.stdout.resume();
    for (const f of this.#onExit.splice(0)) f();
  }

  kill(): boolean {
    this.exit(137);
    return true;
  }

  killSync(): void {
    this.exit(137);
  }

  once(event: "exit" | "error", listener: (() => void) | ((e: Error) => void)): this {
    if (event === "exit") this.#onExit.push(listener as () => void);
    return this;
  }
}
