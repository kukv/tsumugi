// codex app-server 1 つと、標準入出力の JSON-RPC(1 行に 1 つの JSON)で話す。
import { StringDecoder } from "node:string_decoder";
import { ConflictError, errorText } from "../../../domain/errors";
import { trimSpace } from "../../../domain/strings";
import type { GroupProcess } from "../../proc/proc";
import { num, type Obj, obj, str } from "./json";

// AppServer が使う分だけの、起動したプロセス。
export type Spawned = Pick<GroupProcess, "pid" | "stdin" | "stdout" | "stderr" | "exitCode" | "kill" | "killSync"> & {
  once(event: "exit", listener: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
};

// 返事を待つ上限(ミリ秒)の既定。
const defaultRequestTimeoutMs = 30_000;
// 終わったときのエラーに添える stderr の末尾の大きさ。app-server は動いているあいだもログを書くので、短くする。
const stderrTail = 1 << 10;

// ServerError は app-server とのやり取りの失敗。message には codex の出した文が入り、利用者の config.toml の行(鍵を含みうる)が
// そのまま混ざることがある。画面に出すときは、codex の文を含まない shown を使う。
export class ServerError extends Error {
  readonly shown: string;

  constructor(message: string, shown: string) {
    super(message);
    this.shown = shown;
  }
}

// RpcError は app-server が要求を断ったこと。
export class RpcError extends ServerError {
  constructor(message: string) {
    super(message, "codex に要求を断られました");
  }
}

const inLog = "詳しい理由はログにあります";

// shownReason は、cause のうち画面と記録に出してよい理由。出せるものが無ければ空。codex の文はログにだけあることも添える。
export function shownReason(cause: unknown): string {
  if (cause instanceof ConflictError) return cause.message;
  return cause instanceof ServerError ? `${cause.shown}。${inLog}` : "";
}

// refusal は、codex とのやり取りの失敗を、画面と記録に出してよい文の ConflictError にし、全文をログに残す。
// what はできなかったこと、advice は利用者が次にすること(「。」で終える)。
export function refusal(what: string, cause: unknown, advice = ""): ConflictError {
  console.error(what, { err: errorText(cause) });
  if (cause instanceof ConflictError) return new ConflictError(`${what}: ${cause.message}`, { cause });
  const why = cause instanceof ServerError ? `: ${cause.shown}` : "";
  return new ConflictError(`${what}${why}。${advice}${inLog}`, { cause });
}

// app-server から来る要求の番号。返事に同じ値を付ける。
export type RequestID = string | number;

// Listener は app-server から届くものの受け手。
export type Listener = {
  notify(method: string, params: Obj): void;
  ask(id: RequestID, method: string, params: Obj): void;
};

type Waiter = { resolve(v: unknown): void; reject(e: Error): void };

// AppServer は起動した app-server。終わったら、待っている要求を全部失敗にする。
export class AppServer {
  readonly #p: Spawned;
  readonly #waiters = new Map<number, Waiter>();
  readonly #exited = Promise.withResolvers<void>();
  #listener: Listener | undefined;
  #early: ((l: Listener) => void)[] = []; // listen の前に届いたもの
  #lastID = 0;
  #ended = false;
  #tail = Buffer.alloc(0);
  #failure: string | undefined; // 起動できなかった理由

  constructor(p: Spawned) {
    this.#p = p;
    const decoder = new StringDecoder("utf8");
    let rest = "";
    // readline は U+2028 でも行を切り、JSON の文字列の途中で割れるので使わない
    p.stdout.on("data", (b: Buffer) => {
      const lines = (rest + decoder.write(b)).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) this.#read(line);
    });
    p.stderr.on("data", (b: Buffer) => {
      this.#tail = Buffer.concat([this.#tail, b]).subarray(-stderrTail);
    });
    // 終わる前に書いたものを読み切ってから、終わったことにする。孫が出力を持ったままでも、spawnGroup が上限つきで閉じる
    const closed = new Promise<void>((r) => p.stdout.once("close", r));
    p.once("exit", () => void closed.then(() => this.#end()));
    p.once("error", (e) => {
      if (p.pid !== undefined) return;
      this.#failure = errorText(e);
      this.#end();
    });
  }

  get ended(): boolean {
    return this.#ended;
  }

  // 終わったら解決する。投げない。
  get exited(): Promise<void> {
    return this.#exited.promise;
  }

  // 自分から終わった理由の文。終わってから読む。codex の出した文が入るので、画面と記録には endError の shown を使う。
  reason(): string {
    if (this.#failure !== undefined) return `codex を起動できません: ${this.#failure}`;
    // 末尾だけを残したので、先頭で文字が欠けていることがある(壊れた文字は落とす)
    const text = this.#tail.toString("utf8").replaceAll("\uFFFD", "");
    const s = trimSpace(text.replaceAll(/\x1b\[[0-9;]*m/g, ""));
    return `${this.#exitText()}${s === "" ? "" : `: ${s}`}`;
  }

  // シグナルで止まったときは -1
  #exitText(): string {
    return `codex が終了しました（コード ${this.#p.exitCode ?? -1}）`;
  }

  // 自分から終わったことを表すエラー。終わってから読む。
  endError(): ServerError {
    const shown = this.#failure === undefined ? this.#exitText() : "codex を実行できません";
    return new ServerError(this.reason(), shown);
  }

  // listen は届くものの受け手を決める。それまでに届いたものも渡す。
  listen(l: Listener): void {
    this.#listener = l;
    for (const f of this.#early.splice(0)) f(l);
  }

  // request は要求を送り、返事を待つ。断られたら RpcError、終わっているか上限を過ぎたら ServerError を投げる。
  async request(method: string, params: Obj, timeoutMs = defaultRequestTimeoutMs): Promise<Obj> {
    if (this.#ended) throw this.endError();
    const id = ++this.#lastID;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Obj>((resolve, reject) => {
        this.#waiters.set(id, { resolve: (v) => resolve(obj(v)), reject });
        const late = `codex から返事が届きません: ${method}（${timeoutMs} ミリ秒）`;
        timer = setTimeout(() => reject(new ServerError(late, late)), timeoutMs);
        this.#write({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.#waiters.delete(id);
    }
  }

  notify(method: string): void {
    this.#write({ method });
  }

  respond(id: RequestID, result: Obj): void {
    this.#write({ id, result });
  }

  // 応じない要求への返事。
  refuse(id: RequestID, method: string): void {
    this.#write({ id, error: { code: -32601, message: `tsumugi は ${method} に応じません` } });
  }

  // stop は stdin を閉じ、自分から終わるのを timeoutMs 待ってから、子孫ごと止める。終わるまで待つ。
  async stop(timeoutMs: number): Promise<void> {
    if (this.#ended) return;
    this.#p.stdin.end();
    const timer = setTimeout(() => this.#p.kill("SIGKILL"), timeoutMs);
    await this.exited;
    clearTimeout(timer);
  }

  // kill は子孫ごとすぐに止める。同期で、終わるのを待たない。投げない。
  kill(): void {
    if (this.#ended) return;
    try {
      this.#p.killSync();
    } catch (e) {
      console.warn("codex を止められません", { err: errorText(e) });
    }
  }

  #write(v: Obj): void {
    if (this.#ended || this.#p.stdin.writableEnded) return;
    this.#p.stdin.write(`${JSON.stringify(v)}\n`);
  }

  #read(line: string): void {
    let m: Obj;
    try {
      m = obj(JSON.parse(line));
    } catch {
      return;
    }
    const method = str(m["method"]);
    const id = typeof m["id"] === "string" ? m["id"] : num(m["id"]);
    if (method === "") {
      const w = typeof id === "number" ? this.#waiters.get(id) : undefined;
      if (m["error"] === undefined) w?.resolve(m["result"]);
      else w?.reject(new RpcError(str(obj(m["error"])["message"])));
      return;
    }
    const params = obj(m["params"]);
    const pass = (l: Listener) => {
      if (id === undefined) l.notify(method, params);
      else l.ask(id, method, params);
    };
    if (this.#listener === undefined) this.#early.push(pass);
    else pass(this.#listener);
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const w of this.#waiters.values()) w.reject(this.endError());
    this.#exited.resolve();
  }
}
