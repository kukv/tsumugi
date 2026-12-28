// 標準入出力を Channel(1 回の send が 1 回の onMessage に当たる通信路)にする。
// 流れるのは「目印 4 バイト + 本文の長さ 4 バイト(ビッグエンディアン) + UTF-8 の本文」の並び。
// パイプは書いた単位を保たないので、長さで切り分ける。
import { type Readable, Writable } from "node:stream";
import type { Channel } from "../../app/remote/channel";
import { errorText } from "../../domain/errors";

const magic = Buffer.from("TSMG");
// 準備の合図。画面なしの側が最初に 1 回だけ送る。
const ready = Buffer.from("TSMGREDY");
const headerSize = 8;

// maxMessage は 1 通の本文の上限(UTF-8 のバイト数)。いちばん大きい 1 通は、添付 1 つ(20 MB)を base64 にした約 27 MB。
export const maxMessage = 64 * 1024 * 1024;

// 合図の前に届いた、相手のものでない出力(wsl.exe の警告やエラー)を残す上限。
const maxPreamble = 64 * 1024;

export type StreamOptions = {
  // 相手の準備の合図を待つなら、届いたときに呼ぶもの。合図より前に届いたものは通信とみなさない(preamble で読む)。
  readonly onReady?: () => void;
};

// StreamChannel は、読む流れと書く流れの組を Channel にする。
// 目印が合わない、上限を超えた、本文が UTF-8 でない、途中で終わったときは、ログに残して閉じる(読み飛ばして続けない)。
export class StreamChannel implements Channel {
  readonly #output: Writable;
  #onReady: (() => void) | undefined;
  #chunks: Buffer[] = [];
  #size = 0;
  // 次に切り出せるまでに要るバイト数
  #need = headerSize;
  // 本文を待っているか(false なら見出しを待っている)
  #inBody = false;
  #closed = false;
  readonly #queue: string[] = [];
  #message: ((text: string) => void) | undefined;
  #close: (() => void) | undefined;

  constructor(input: Readable, output: Writable, opts: StreamOptions = {}) {
    this.#output = output;
    this.#onReady = opts.onReady;
    input.on("data", (b: Buffer) => this.#receive(b));
    input.on("end", () => this.#end());
    // 読む側を壊されたときは end が来ない
    input.on("close", () => this.#end());
    input.on("error", (e) => this.#fail("標準入出力の通信を読めません", errorText(e)));
    // 相手が先に終わったとき(EPIPE)
    output.on("error", (e) => this.#fail("標準入出力の通信に書けません", errorText(e)));
  }

  // 準備の合図を送る。
  ready(): void {
    if (!this.#closed) this.#output.write(ready);
  }

  // 合図を待つあいだに届いたもの。
  preamble(): Buffer {
    return this.#onReady === undefined ? Buffer.alloc(0) : Buffer.concat(this.#chunks);
  }

  send(text: string): void {
    if (this.#closed) return;
    const size = Buffer.byteLength(text);
    if (size > maxMessage) {
      this.#fail("送る 1 通が大きすぎます", `${size} バイト`);
      return;
    }
    const b = Buffer.allocUnsafe(headerSize + size);
    magic.copy(b);
    b.writeUInt32BE(size, magic.length);
    b.write(text, headerSize);
    this.#output.write(b);
  }

  onMessage(cb: (text: string) => void): void {
    this.#message = cb;
    for (let text = this.#queue.shift(); text !== undefined; text = this.#queue.shift()) this.#deliver(cb, text);
  }

  onClose(cb: () => void): void {
    this.#close = cb;
    if (this.#closed) this.#notifyClose();
  }

  // 送り終えていないものは送ってから、書く側を閉じる。まだ渡していないものは捨てる。
  close(): void {
    this.#queue.length = 0;
    this.#finish();
  }

  #receive(b: Buffer): void {
    if (this.#closed) return;
    this.#chunks.push(b);
    this.#size += b.length;
    if (this.#onReady !== undefined && !this.#awaitReady(this.#onReady)) return;
    // 大きな 1 通が細かく分かれて届いても写し直しが増えないよう、要る分がそろってからつなぐ
    while (!this.#closed && this.#size >= this.#need) this.#take();
  }

  #awaitReady(onReady: () => void): boolean {
    const got = Buffer.concat(this.#chunks);
    const at = got.indexOf(ready);
    const rest = at < 0 ? got.subarray(-maxPreamble) : got.subarray(at + ready.length);
    this.#chunks = [rest];
    this.#size = rest.length;
    if (at < 0) return false;
    if (at > 0) console.warn("準備の合図の前に出力がありました", { bytes: at });
    this.#onReady = undefined;
    onReady();
    return true;
  }

  // 見出しか本文を 1 つ切り出す。
  #take(): void {
    const all = this.#chunks.length === 1 ? (this.#chunks[0] ?? Buffer.alloc(0)) : Buffer.concat(this.#chunks);
    const b = all.subarray(0, this.#need);
    this.#chunks = [all.subarray(this.#need)];
    this.#size -= this.#need;
    if (!this.#inBody) {
      const size = b.readUInt32BE(magic.length);
      if (!b.subarray(0, magic.length).equals(magic)) {
        this.#fail("標準入出力に、通信でないものが混ざりました", "目印が合いません");
      } else if (size > maxMessage) {
        this.#fail("届いた 1 通が大きすぎます", `${size} バイト`);
      }
      this.#need = size;
      this.#inBody = true;
      return;
    }
    this.#need = headerSize;
    this.#inBody = false;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
    } catch (e) {
      this.#fail("届いた 1 通を読めません", errorText(e));
      return;
    }
    if (this.#message === undefined) this.#queue.push(text);
    else this.#deliver(this.#message, text);
  }

  #deliver(cb: (text: string) => void, text: string): void {
    try {
      cb(text);
    } catch (e) {
      console.error("届いたものの受け手が投げました", { err: errorText(e) });
    }
  }

  #end(): void {
    if (this.#closed) return;
    if (this.#onReady === undefined && (this.#inBody || this.#size > 0)) {
      this.#fail("標準入出力の通信が途中で終わりました", `${this.#size} / ${this.#need} バイト`);
      return;
    }
    this.#finish();
  }

  #fail(what: string, err: string): void {
    if (this.#closed) return;
    console.error(what, { err });
    this.#finish();
  }

  #finish(): void {
    if (this.#closed) return;
    this.#closed = true;
    // preamble は、閉じたあとも読めるように残す
    if (this.#onReady === undefined) this.#chunks = [];
    this.#output.end();
    this.#notifyClose();
  }

  #notifyClose(): void {
    const cb = this.#close;
    this.#close = undefined;
    try {
      cb?.();
    } catch (e) {
      console.error("閉じたことの受け手が投げました", { err: errorText(e) });
    }
  }
}

// openStdio は、このプロセスの標準入出力を Channel にし、準備ができたことを相手に知らせる。画面なしの側が 1 回だけ呼ぶ。
// 標準出力に通信だけを流すため、console と process.stdout に書かれたものは標準エラーに回す。
// 相手が標準入力を閉じるか、相手が終わると onClose が呼ばれる。
export function openStdio(): Channel {
  // fs で fd に直に書くと、パイプがいっぱいのとき大きな 1 通が失敗する(EAGAIN)ので、process.stdout の元の write を使う
  const { stdout } = process;
  const write = stdout.write.bind(stdout) as (b: Uint8Array, cb: (e?: Error | null) => void) => boolean;
  const output = new Writable({
    write: (b: Buffer, _, done) => void write(b, done),
    final: (done) => void stdout.end(done),
  });
  stdout.on("error", (e) => output.destroy(e));
  process.stdout.write = process.stderr.write.bind(process.stderr);
  for (const m of ["log", "info", "debug"] as const) console[m] = (...args: unknown[]) => console.error(...args);
  const ch = new StreamChannel(process.stdin, output);
  ch.ready();
  return ch;
}
