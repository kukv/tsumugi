// リモートセッションの通信路を WebSocket で運ぶ。
// 待ち受けは 127.0.0.1 だけで、tailnet へは tailscale serve が中継する。相手が誰かの確かめは app/remote が行う。
import type { Channel, Dialer } from "../../app/remote/channel";
import { errorText } from "../../domain/errors";

// 1 通の上限。app/remote は大きな要求を 256 KiB ごとに分けて送る。認証の前にも届くので、小さく抑える。
const maxMessage = 1024 * 1024;
// 相手が読むのを待って溜める上限。過ぎたら、欠けたまま続けずに切る。
const maxBuffered = 256 * 1024 * 1024;
// close のあと、送り残しを流して閉じ終わるのを待つ上限。過ぎたら切り捨てる。
const closeGrace = 5000;
// つながるのを待つ上限。
const dialTimeout = 10_000;

// 待ち受ける道。ほかの道は 404 で断る。
export const socketPath = "/remote";

// Socket は、サーバーの側とつなぐ側の WebSocket の違いを隠す。
type Socket = {
  // 送れなければ(溜める上限を超えたか、もう閉じていれば) false
  send(text: string): boolean;
  close(): void;
  terminate(): void;
};

// SocketChannel は 1 本の WebSocket。
class SocketChannel implements Channel {
  readonly #socket: Socket;
  readonly #early: string[] = []; // onMessage を結ぶ前に届いたもの
  #message: ((text: string) => void) | undefined;
  #closed: (() => void) | undefined;
  #ended = false;
  #notified = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(socket: Socket) {
    this.#socket = socket;
  }

  send(text: string): void {
    if (this.#ended) return;
    if (this.#socket.send(text)) return;
    console.warn("WebSocket で送れないので切ります");
    this.#end();
    this.#socket.terminate();
  }

  onMessage(cb: (text: string) => void): void {
    this.#message = cb;
    for (const text of this.#early.splice(0)) cb(text);
  }

  onClose(cb: () => void): void {
    this.#closed = cb;
    if (this.#ended) this.#notify();
  }

  // 相手が応答しなくても、受け手にはすぐ閉じたことを知らせる。送り残しは closeGrace まで流す。
  close(): void {
    if (this.#ended) return;
    this.#end();
    this.#timer = setTimeout(() => this.#socket.terminate(), closeGrace);
    this.#socket.close();
  }

  // 届いたものを渡す。文字列でないものと大きすぎるものは、決まりを破っているので切る。
  receive(data: unknown): void {
    if (this.#ended) return;
    if (typeof data !== "string" || data.length > maxMessage) {
      console.warn("WebSocket で扱えないものが届いたので切ります");
      this.#end();
      this.#socket.terminate();
      return;
    }
    if (this.#message === undefined) this.#early.push(data);
    else this.#message(data);
  }

  // WebSocket が閉じ終わった
  ended(): void {
    clearTimeout(this.#timer);
    this.#end();
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#notify();
  }

  // send や close を呼んだ処理の途中に割り込まないよう、あとで知らせる
  #notify(): void {
    const cb = this.#closed;
    if (cb === undefined || this.#notified) return;
    this.#notified = true;
    queueMicrotask(cb);
  }
}

export type ListenOptions = {
  // 待ち受けるポート。0 なら空いているもの
  readonly port: number;
  // つながるたびに呼ぶ。login は tailscale serve が付けた利用者名で、付いていなければ undefined。
  // 同じ PC のプロセスは serve を通さずに名乗れるので、login だけで相手を信じない。
  readonly onChannel: (channel: Channel, login: string | undefined) => void;
};

export type Listener = { readonly port: number; close(): Promise<void> };

type SocketData = { readonly login: string | undefined; channel: SocketChannel | undefined };

// listen は 127.0.0.1 で待ち受ける。ポートが使われていれば投げる。
// Origin の付いた接続(ブラウザのページから)は断る。
export function listen(opts: ListenOptions): Listener {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: opts.port,
    fetch(req, srv) {
      if (new URL(req.url).pathname !== socketPath) return new Response(null, { status: 404 });
      if (req.headers.has("origin")) {
        console.warn("ブラウザからの接続を断りました");
        return new Response(null, { status: 403 });
      }
      const data: SocketData = { login: req.headers.get("tailscale-user-login") ?? undefined, channel: undefined };
      return srv.upgrade(req, { data }) ? undefined : new Response(null, { status: 426 });
    },
    websocket: {
      data: {} as SocketData,
      maxPayloadLength: maxMessage,
      backpressureLimit: maxBuffered,
      closeOnBackpressureLimit: true,
      // 生存の確かめは app/remote が行う
      idleTimeout: 0,
      sendPings: false,
      open(ws) {
        const channel = new SocketChannel({
          // 0 は捨てた、-1 は溜めた
          send: (text) => ws.send(text) !== 0,
          close: () => ws.close(),
          terminate: () => ws.terminate(),
        });
        ws.data.channel = channel;
        opts.onChannel(channel, ws.data.login);
      },
      message: (ws, data) => ws.data.channel?.receive(data),
      close: (ws) => ws.data.channel?.ended(),
    },
  });
  return { port: server.port ?? opts.port, close: () => server.stop(true) };
}

// WebSocketDialer は相手の待ち受けにつなぐ。url は wss://<相手の名前>:<ポート> で、道は付けない。
export class WebSocketDialer implements Dialer {
  readonly #url: string;

  constructor(url: string) {
    this.#url = new URL(socketPath, url).href;
  }

  // つながるまで待つ。取り消しと時間切れは、その reason のまま投げる。
  dial(signal?: AbortSignal): Promise<Channel> {
    const timeout = AbortSignal.timeout(dialTimeout);
    const stop = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    if (stop.aborted) return Promise.reject(stop.reason);
    return new Promise((resolve, reject) => {
      // DOM の型が勝つので、Bun にだけある terminate を足して読む
      const ws = new WebSocket(this.#url) as WebSocket & { terminate(): void };
      const channel = new SocketChannel({
        send(text) {
          if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > maxBuffered) return false;
          ws.send(text);
          return true;
        },
        close: () => ws.close(),
        terminate: () => ws.terminate(),
      });
      const onAbort = () => {
        ws.terminate();
        reject(stop.reason);
      };
      stop.addEventListener("abort", onAbort, { once: true });
      let reason = "接続を閉じられました";
      ws.onopen = () => {
        stop.removeEventListener("abort", onAbort);
        resolve(channel);
      };
      ws.onmessage = (e) => channel.receive(e.data);
      ws.onerror = (e) => {
        reason = errorText("error" in e && e.error !== undefined ? e.error : reason);
      };
      // つながる前に閉じたら、開けなかったということ。error のあとにも close が来る
      ws.onclose = () => {
        stop.removeEventListener("abort", onAbort);
        reject(new Error(`WebSocket でつなげません: ${reason}`));
        channel.ended();
      };
    });
  }
}
