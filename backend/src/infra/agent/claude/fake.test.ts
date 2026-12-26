import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
// 偽の claude(テストを持たない共有の補助)。Agent SDK の spawnClaudeCodeProcess に渡し、
// stdin の stream-json の行を読んで、録画(testdata/*.jsonl)を stdout に流し直す。
// テストの入ったファイルを import すると bun がそのテストも流すことがあるので、補助はテストを持たない .test.ts に置く。
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";

type Obj = Record<string, unknown>;

// EventEmitter の listener の型。
type Listener = Parameters<EventEmitter["on"]>[1];

export const testdata = path.join(import.meta.dir, "testdata");

// 録画の行を読む。空行は捨てる。
export function fixtureLines(name: string): Obj[] {
  return readFileSync(path.join(testdata, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Obj);
}

// initialize.json の返事の中身(録画のもの。request_id は "tsumugi-init")。
export function initializeResponse(): Obj {
  const raw = JSON.parse(readFileSync(path.join(testdata, "initialize.json"), "utf8")) as {
    response: { response: Obj };
  };
  return raw.response.response;
}

export type FakeOptions = {
  // 流し直す録画の名前。user の行が来るたびに、次のターン(result の行まで)を流す。無ければ何も流さない。
  readonly fixture?: string;
  // fixture の代わりに流すターン(各ターンは result の行で終わる)。
  readonly turns?: readonly (readonly Obj[])[];
  // initialize に返事をするか(既定は true)。
  readonly answerInitialize?: boolean;
  // initialize の返事に足す項目(hook_on_failure_supported は既定で true)。
  readonly initialize?: Obj;
  // stdin が閉じたときに 0 で終わるか(既定は true)。false なら居座る(kill されるまで終わらない)。
  readonly exitOnEof?: boolean;
  // stdin が閉じて終わるときの終了コード(既定は 0)。
  readonly eofExitCode?: number;
  // kill を受けたときに、シグナルで終わらず、受けて自分でこのコードで終わる(SIGTERM を受けて 143 で終わる CLI)。
  readonly exitCodeOnKill?: number;
  // SDK からの制御要求(get_usage など)の subtype ごとの返事。response なら成功、error なら失敗で答え、
  // silent なら答えない。無い subtype には成功だけを返す。
  readonly controls?: Readonly<
    Record<string, { readonly response: Obj } | { readonly error: string } | { readonly silent: true }>
  >;
};

// FakeProcess は SDK の SpawnedProcess を満たす偽のプロセス。
export class FakeProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly spawnOptions: SpawnOptions;
  // stdin に届いた行(JSON として読んだもの)。
  readonly received: Obj[] = [];
  readonly #events = new EventEmitter();
  readonly #opts: FakeOptions;
  readonly #turns: Obj[][];
  #killed = false;
  #exitCode: number | null = null;
  #signalCode: NodeJS.Signals | null = null;
  #ended = false;
  #nextId = 0;
  // SDK の control_response を待つもの(request_id → 受け取り)。
  readonly #waiting = new Map<string, (r: Obj) => void>();
  // 行が届いたことを待つもの。
  #lineWaiters: (() => void)[] = [];
  // ターンを流す処理を直列にする。
  #replay: Promise<void> = Promise.resolve();

  constructor(o: SpawnOptions, opts: FakeOptions) {
    this.spawnOptions = o;
    this.#opts = opts;
    this.#turns =
      opts.turns?.map((t) => [...t]) ?? (opts.fixture === undefined ? [] : turnsOf(fixtureLines(opts.fixture)));
    let buf = "";
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string) => {
      buf += chunk;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim() !== "") this.#onLine(JSON.parse(line) as Obj);
      }
    });
    this.stdin.on("end", () => {
      if (this.#opts.exitOnEof ?? true) void this.#replay.then(() => this.exit(this.#opts.eofExitCode ?? 0));
    });
  }

  get killed(): boolean {
    return this.#killed;
  }

  get exitCode(): number | null {
    return this.#exitCode;
  }

  get signalCode(): NodeJS.Signals | null {
    return this.#signalCode;
  }

  // kill は Unix のシグナルと同じく、すぐに終わったことにする。
  kill(sig: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.#ended) return false;
    this.#killed = true;
    const code = this.#opts.exitCodeOnKill;
    if (code === undefined) this.#finish(null, sig);
    else this.#finish(code, null);
    return true;
  }

  // 外から(OOM や手で)シグナルで止められたことにする。こちら側の kill ではないので killed は false のまま。
  killedOutside(sig: NodeJS.Signals, stderr = ""): void {
    if (this.#ended) return;
    if (stderr !== "") this.stderr.write(stderr);
    this.#finish(null, sig);
  }

  on(event: "exit" | "error", listener: Listener): this {
    this.#events.on(event, listener);
    return this;
  }

  once(event: "exit" | "error", listener: Listener): this {
    this.#events.once(event, listener);
    return this;
  }

  off(event: "exit" | "error", listener: Listener): this {
    this.#events.off(event, listener);
    return this;
  }

  // 1 行を stdout に書く。
  write(line: Obj): void {
    if (!this.#ended) this.stdout.write(`${JSON.stringify(line)}\n`);
  }

  // stderr に書いて code で終わる。
  exit(code: number, stderr = ""): void {
    if (this.#ended) return;
    if (stderr !== "") this.stderr.write(stderr);
    this.#finish(code, null);
  }

  // CLI からの control_request を流し、SDK の control_response の response を返す。
  request(request: Obj, requestId = `fake-${++this.#nextId}`): Promise<Obj> {
    const got = this.#response(requestId);
    this.write({ type: "control_request", request_id: requestId, request });
    return got;
  }

  // CLI が control_request を取り下げたことを流す。
  cancel(requestId: string): void {
    this.write({ type: "control_cancel_request", request_id: requestId });
  }

  // 合成したフックの呼び出し(PreToolUse)を流し、フックの返事を返す。callback_id は SDK が登録順に振る hook_0。
  hookCallback(toolName: string, toolInput: unknown, cwd: string, callbackId = "hook_0"): Promise<Obj> {
    const toolUseId = `toolu_fake_${this.#nextId + 1}`;
    return this.request({
      subtype: "hook_callback",
      callback_id: callbackId,
      input: {
        hook_event_name: "PreToolUse",
        tool_name: toolName,
        tool_input: toolInput,
        tool_use_id: toolUseId,
        cwd,
        session_id: "s-fake",
        transcript_path: "",
      },
      tool_use_id: toolUseId,
    });
  }

  // in-process の MCP サーバーへの JSON-RPC の要求を流し、mcp_response を返す。
  async mcpMessage(serverName: string, message: Obj): Promise<Obj> {
    const r = await this.request({ subtype: "mcp_message", server_name: serverName, message });
    return ((r["response"] as Obj)["response"] as Obj)["mcp_response"] as Obj;
  }

  // pred に合う行が届くまで待つ(届いていればすぐ返す)。
  async waitLine(pred: (l: Obj) => boolean, ms = 5000): Promise<Obj> {
    const until = Date.now() + ms;
    for (;;) {
      const hit = this.received.find(pred);
      if (hit !== undefined) return hit;
      if (Date.now() > until) throw new Error(`stdin に行が届かない: ${JSON.stringify(this.received)}`);
      await new Promise<void>((r) => {
        this.#lineWaiters.push(r);
        setTimeout(r, 50);
      });
    }
  }

  #response(requestId: string): Promise<Obj> {
    return new Promise((resolve) => this.#waiting.set(requestId, resolve));
  }

  #onLine(l: Obj): void {
    this.received.push(l);
    const ws = this.#lineWaiters;
    this.#lineWaiters = [];
    for (const w of ws) w();
    switch (l["type"]) {
      case "control_request": {
        const id = String(l["request_id"]);
        const req = l["request"] as Obj;
        if (req["subtype"] === "initialize") {
          if (this.#opts.answerInitialize ?? true) {
            this.#respond(id, { ...initializeResponse(), hook_on_failure_supported: true, ...this.#opts.initialize });
          }
          return;
        }
        const answer = this.#opts.controls?.[String(req["subtype"])];
        if (answer !== undefined) {
          if ("silent" in answer) return;
          if ("error" in answer) this.#respondError(id, answer.error);
          else this.#respond(id, answer.response);
          return;
        }
        // interrupt などは成功だけを返す
        this.#respond(id, {});
        return;
      }
      case "control_response": {
        const res = l["response"] as Obj;
        const id = String(res["request_id"]);
        const w = this.#waiting.get(id);
        if (w !== undefined) {
          this.#waiting.delete(id);
          w(l);
        }
        return;
      }
      case "user": {
        const turn = this.#turns.shift();
        if (turn !== undefined) this.#replay = this.#replay.then(() => this.#play(turn));
        return;
      }
    }
  }

  #respond(requestId: string, response: Obj): void {
    this.write({ type: "control_response", response: { subtype: "success", request_id: requestId, response } });
  }

  #respondError(requestId: string, error: string): void {
    this.write({ type: "control_response", response: { subtype: "error", request_id: requestId, error } });
  }

  // 録画の 1 ターンを流す。can_use_tool の要求を流したら、SDK の返事が来るまで先へ進まない。
  async #play(turn: Obj[]): Promise<void> {
    for (const l of turn) {
      if (this.#ended) return;
      if (l["type"] === "control_request") {
        const id = String(l["request_id"]);
        const got = this.#response(id);
        this.write(l);
        await got;
        continue;
      }
      this.write(l);
    }
  }

  #finish(code: number | null, sig: NodeJS.Signals | null): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#exitCode = code;
    this.#signalCode = sig;
    this.stdout.end();
    this.stderr.end();
    // 返事を待っているものは、終わったので返事が来ないまま捨てる
    this.#waiting.clear();
    queueMicrotask(() => this.#events.emit("exit", code, sig));
  }
}

// 録画をターンに分ける。ターンは result の行で終わる。録画にある中断の返事(control_response)は捨てる
// (SDK は自分の request_id で中断を送り、偽のプロセスが返事をする)。result より後ろに残った行も捨てる。
function turnsOf(lines: Obj[]): Obj[][] {
  const turns: Obj[][] = [];
  let cur: Obj[] = [];
  for (const l of lines) {
    if (l["type"] === "control_response") continue;
    cur.push(l);
    if (l["type"] === "result") {
      turns.push(cur);
      cur = [];
    }
  }
  return turns;
}

// fakeSpawner は SDK の spawnClaudeCodeProcess に渡す関数と、起動した偽のプロセスを返す。
export function fakeSpawner(opts: FakeOptions = {}): {
  spawn: (o: SpawnOptions) => FakeProcess;
  procs: FakeProcess[];
  last: () => FakeProcess;
} {
  const procs: FakeProcess[] = [];
  return {
    spawn: (o) => {
      const p = new FakeProcess(o, opts);
      procs.push(p);
      return p;
    },
    procs,
    last: () => {
      const p = procs.at(-1);
      if (p === undefined) throw new Error("偽のプロセスがまだ起動していない");
      return p;
    },
  };
}
