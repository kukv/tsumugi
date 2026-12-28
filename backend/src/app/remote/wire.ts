// 確かめ合ったあとの通信。1 通(Message)を運び、生存を確かめる。
//
// 送るとき: Message → JSON → UTF-8 → 256 KiB ごとに分ける → 先頭に 1 バイト(1 = 続く、0 = 最後)→ Codec.seal → Channel の 1 通。
// 通し番号: 向きごとに 0 から始め、Channel の 1 通ごとに 1 つ進める。番号は送らず、受ける側が自分で数えた番号で開く。
//   番号は AES-GCM の使い捨ての値なので、抜け・並べ替え・使い回し・差し込みは、どれも開けずに切断になる。
//   鍵は接続ごとに作るので、番号が 0 に戻っても、同じ鍵と番号の組は二度と出ない。
import type { Clock, Greeting } from "./deps";
import { parseObject } from "./json";
import type { Mailbox } from "./mailbox";

// Codec は Channel の 1 通の包み方。確かめ合った相手とは暗号化し、WSL の標準入出力では包むだけにする。
// open は開けなければ undefined。
export interface Codec {
  seal(counter: number, plain: Uint8Array): string;
  open(counter: number, sealed: string): Uint8Array | undefined;
}

// plainCodec は暗号化しない包み方。このプロセスが起こした子(WSL)のように、相手を確かめなくてよい通信路でだけ使う。
export const plainCodec: Codec = {
  seal: (_, plain) => {
    let s = "";
    for (const b of plain) s += String.fromCharCode(b);
    return btoa(s);
  },
  open: (_, sealed) => {
    try {
      return Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0));
    } catch {
      return undefined;
    }
  },
};

// 結果を返せなかった理由。expired は実行したが結果をもう覚えていない、too_large は大きすぎて返せない、
// forbidden は許していない操作、failed は受ける側の不具合。
export type LostReason = "expired" | "too_large" | "forbidden" | "failed";
const lostReasons: readonly string[] = ["expired", "too_large", "forbidden", "failed"] satisfies LostReason[];

export type Message =
  | { readonly t: "ready"; readonly version: string; readonly boot: string }
  | { readonly t: "ping" }
  | { readonly t: "req"; readonly id: string; readonly method: string; readonly params?: unknown }
  | { readonly t: "res"; readonly id: string; readonly result?: unknown }
  | { readonly t: "lost"; readonly id: string; readonly reason: LostReason }
  | { readonly t: "push"; readonly name: string; readonly payload?: unknown };

const pingEveryMs = 15_000;
const silenceLimitMs = 45_000;
const chunkBytes = 256 * 1024;
// 組み立てた 1 通の上限(UTF-8 のバイト数)。
export const maxMessageBytes = 64 * 1024 * 1024;

export class Wire {
  private sent = 0;
  private received = 0;
  private parts: Uint8Array[] = [];
  private partBytes = 0;
  private queue: Message[] = [];
  private handler: ((m: Message) => void) | undefined;
  private lastHeard: number;
  private stopPing = (): void => {};
  private stopWatch = (): void => {};

  constructor(
    private readonly box: Mailbox,
    private readonly codec: Codec,
    private readonly clock: Clock,
  ) {
    this.lastHeard = clock.now().getTime();
    this.schedulePing();
    this.watch();
    box.onClose(() => {
      this.stopPing();
      this.stopWatch();
      this.parts = [];
    });
    box.take((text) => this.receive(text));
  }

  get closed(): boolean {
    return this.box.closed;
  }

  close(): void {
    this.box.close();
  }

  onClose(cb: () => void): void {
    this.box.onClose(cb);
  }

  // 1 通を送る。大きすぎれば何も送らずに false を返す(接続は切らない)。閉じていれば捨てる。
  send(m: Message): boolean {
    const bytes = new TextEncoder().encode(JSON.stringify(m));
    if (bytes.length > maxMessageBytes) return false;
    for (let at = 0; at < bytes.length; at += chunkBytes) {
      const chunk = bytes.subarray(at, at + chunkBytes);
      const frame = new Uint8Array(chunk.length + 1);
      frame[0] = at + chunkBytes < bytes.length ? 1 : 0;
      frame.set(chunk, 1);
      this.box.send(this.codec.seal(this.sent++, frame));
    }
    return true;
  }

  // 版と起動の ID を交わす。ほかのものが先に届いたら切る。切れたら undefined。
  // これを交わすまで、要求は送らず、受けない。
  greet(own: Greeting): Promise<Greeting | undefined> {
    this.send({ t: "ready", version: own.version, boot: own.boot });
    return new Promise((resolve) => {
      this.onClose(() => resolve(undefined));
      this.listen((m) => {
        this.handler = undefined;
        if (m.t === "ready") resolve({ version: m.version, boot: m.boot });
        else this.close();
      });
    });
  }

  // 届いたものを受ける。溜まっている分は先に渡す。
  listen(handler: (m: Message) => void): void {
    this.handler = handler;
    while (this.handler !== undefined && !this.closed) {
      const m = this.queue.shift();
      if (m === undefined) return;
      this.handler(m);
    }
  }

  // 黙ったままの時間を確かめ、上限を過ぎていれば切る。
  // スリープのあいだはタイマーも止まるので、復帰したときにすぐ気づけるよう、外からも呼べるようにする。
  check(): void {
    if (this.clock.now().getTime() - this.lastHeard >= silenceLimitMs) this.close();
  }

  private schedulePing(): void {
    this.stopPing = this.clock.after(pingEveryMs, () => {
      this.check();
      if (this.closed) return;
      this.send({ t: "ping" });
      this.schedulePing();
    });
  }

  private watch(): void {
    const left = Math.max(1, this.lastHeard + silenceLimitMs - this.clock.now().getTime());
    this.stopWatch = this.clock.after(left, () => {
      this.check();
      if (!this.closed) this.watch();
    });
  }

  private receive(text: string): void {
    const frame = this.codec.open(this.received++, text);
    const more = frame?.[0];
    if (frame === undefined || (more !== 0 && more !== 1)) {
      this.close();
      return;
    }
    // 大きな 1 通を受けている途中でも、分けた分が届くあいだは生きているとみなす
    this.lastHeard = this.clock.now().getTime();
    this.parts.push(frame.subarray(1));
    this.partBytes += frame.length - 1;
    if (this.partBytes > maxMessageBytes) {
      this.close();
      return;
    }
    if (more === 1) return;
    const m = parseMessage(join(this.parts, this.partBytes));
    this.parts = [];
    this.partBytes = 0;
    if (m === undefined) this.close();
    else if (m.t === "ping") return;
    else if (this.handler !== undefined) this.handler(m);
    else this.queue.push(m);
  }
}

function join(parts: readonly Uint8Array[], size: number): Uint8Array {
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

function parseMessage(bytes: Uint8Array): Message | undefined {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  const m = parseObject(text);
  if (m === undefined) return undefined;
  const str = (key: string): string | undefined => (typeof m[key] === "string" ? m[key] : undefined);
  const id = str("id");
  switch (m["t"]) {
    case "ping":
      return { t: "ping" };
    case "ready": {
      const version = str("version");
      const boot = str("boot");
      return version === undefined || boot === undefined ? undefined : { t: "ready", version, boot };
    }
    case "req": {
      const method = str("method");
      return id === undefined || method === undefined ? undefined : { t: "req", id, method, params: m["params"] };
    }
    case "res":
      return id === undefined ? undefined : { t: "res", id, result: m["result"] };
    case "lost": {
      const reason = str("reason");
      if (id === undefined || reason === undefined || !lostReasons.includes(reason)) return undefined;
      return { t: "lost", id, reason: reason as LostReason };
    }
    case "push": {
      const name = str("name");
      return name === undefined ? undefined : { t: "push", name, payload: m["payload"] };
    }
    default:
      return undefined;
  }
}
