// 互いの証明書を確かめられる TLS 1.3 の接続。証明書は CA で確かめず、指紋を手順(app/remote)に渡して照合させる。
// 届いた中身はログに出さない。
import { constants } from "node:crypto";
import net from "node:net";
import os from "node:os";
import tls from "node:tls";
import type { Conn, Identity, Transport } from "../../app/remote/transport";
import { ConflictError, errorText } from "../../domain/errors";
import type { Address, Fingerprint } from "../../domain/remote/remote";
import { createIdentity, fingerprint, fingerprintOf } from "./certificate";

const defaultPort = 28_460;
const defaultHost = "0.0.0.0";
const defaultConfirmMs = 10_000;
// 照合が済んでいない接続の枠。
const maxUnverified = 8;
// 1 通の上限(改行を除くバイト数)。
const narrowLine = 1024;
export const wideLine = 64 * 1024;
// 区切りごとに届いてよい通数と、送る側でたまってよいバイト数。1 件の返事は最大で約 2.4 MB・40 通になる。
const windowMs = 10_000;
const maxLines = 1000;
const maxBuffered = 8 * 1024 * 1024;
// finish が、送り終えるのを待つ上限。
const finishMs = 1000;

const protocol = {
  minVersion: "TLSv1.3",
  maxVersion: "TLSv1.3",
  // 相手の証明書を受け取り、CA での確かめの結果では切らない(照合は自前)
  rejectUnauthorized: false,
} as const;

export function serverOptions(i: Identity): tls.TlsOptions {
  // 再開した接続は相手の証明書を確かめ直さず、前の相手の指紋になるので、チケットを配らない
  return { ...protocol, key: i.key, cert: i.cert, requestCert: true, secureOptions: constants.SSL_OP_NO_TICKET };
}

export function clientOptions(i: Identity): tls.ConnectionOptions {
  return { ...protocol, key: i.key, cert: i.cert };
}

// ハンドシェイクが済んだ接続を包む。
export function conn(s: tls.TLSSocket, now: () => number = () => performance.now()): Conn {
  const der = s.getPeerCertificate()?.raw;
  const peer: Fingerprint | undefined = der === undefined ? undefined : fingerprintOf(der);
  let limit = narrowLine;
  // 切ると決めたら、届いたものを渡さない。
  let done = false;
  let pending = Buffer.alloc(0);
  // 今の区切りが始まった時刻と、その中で届いた通数
  let windowStart: number | undefined;
  let count = 0;
  const tooMany = () => {
    const at = now();
    if (windowStart === undefined || at - windowStart >= windowMs) {
      windowStart = at;
      count = 0;
    }
    return ++count > maxLines;
  };
  // 切れた理由は close で分かる。受けないと、処理されない例外になる。
  s.on("error", () => {});
  const closed = new Promise<void>((resolve) => s.once("close", () => resolve()));
  const close = () => {
    done = true;
    s.destroy();
  };
  return {
    peer,
    closed,
    close,
    // 読み始めるまで、届いた分はソケットが持つ(いっぱいになれば、相手の送信が止まる)
    start(onLine) {
      s.on("data", (chunk: Buffer) => {
        if (done) return;
        pending = Buffer.concat([pending, chunk]);
        for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
          if (end > limit || tooMany()) return close();
          const line = pending.toString("utf8", 0, end);
          pending = pending.subarray(end + 1);
          onLine(line);
          if (done) return;
        }
        if (pending.length > limit) close();
      });
    },
    // dial した接続には外すものが無い。受けた接続は listen が差し替える
    trust() {},
    widen() {
      limit = wideLine;
    },
    send(line) {
      if (s.destroyed || s.writableEnded) return;
      // Bun は文字列のままだと writableLength を文字数で数えるので、バイトにして渡す
      s.write(Buffer.from(`${line}\n`));
      // 相手が読まないと、こちらのメモリにたまり続ける
      if (s.writableLength > maxBuffered) close();
    },
    finish() {
      done = true;
      if (s.destroyed) return;
      // 相手が先に終わりを送ると、こちらも終わり始めている。流しきれないと閉じないので、時間の上限は付ける
      if (!s.writableEnded) s.end();
      // 相手の終わりまで読まないと、閉じない
      s.resume();
      const timer = setTimeout(close, finishMs);
      s.once("close", () => clearTimeout(timer));
    },
  };
}

export class Tls implements Transport {
  private readonly port: number;
  private readonly host: string;
  private readonly confirmMs: number;

  constructor(o: { port?: number; host?: string; confirmMs?: number } = {}) {
    this.port = o.port ?? defaultPort;
    this.host = o.host ?? defaultHost;
    this.confirmMs = o.confirmMs ?? defaultConfirmMs;
  }

  createIdentity(): Identity {
    return createIdentity();
  }

  fingerprint(i: Identity): Fingerprint {
    return fingerprint(i);
  }

  // 未確認の枠と時間の上限は、TCP の接続を受けた時から数える。そのため tls.Server を使わず、
  // TCP の接続を自分で TLS に包む。
  listen(i: Identity, onConn: (c: Conn) => void): Promise<{ close(): void }> {
    // 未確認の接続を切る関数
    const unverified = new Set<() => void>();
    const server = net.createServer((raw) => {
      raw.on("error", () => {});
      if (unverified.size >= maxUnverified) {
        raw.destroy();
        return;
      }
      const s = new tls.TLSSocket(raw, { isServer: true, ...serverOptions(i) });
      s.on("error", () => {});
      const drop = () => {
        // close を待たずに枠を戻す
        release();
        s.destroy();
        raw.destroy();
      };
      const timer = setTimeout(drop, this.confirmMs);
      const release = () => {
        clearTimeout(timer);
        unverified.delete(drop);
      };
      unverified.add(drop);
      s.once("close", release);
      s.once("secure", () => {
        onConn({ ...conn(s), trust: release });
      });
    });
    const failed = (cause: unknown) =>
      new ConflictError(
        `ポート ${this.port} で待ち受けられません。ほかのアプリか、もう 1 つの tsumugi が使っていないか確かめてください`,
        { cause },
      );
    return new Promise((resolve, reject) => {
      const onError = (e: Error) => reject(failed(e));
      server.once("error", onError);
      try {
        // exclusive を付けない。Windows では、受けた接続が生きている間、閉じたあとに同じポートで
        // 待ち受け直せなくなる。付けなくても、待ち受け中のポートへの重ねての待ち受けは断られる
        server.listen({ port: this.port, host: this.host }, () => {
          server.off("error", onError);
          server.on("error", (e) => console.warn("リモート接続の待ち受けでエラー", { err: errorText(e) }));
          resolve({
            close() {
              server.close();
              for (const drop of unverified) drop();
            },
          });
        });
      } catch (e) {
        reject(failed(e));
      }
    });
  }

  dial(i: Identity, to: Address, signal: AbortSignal): Promise<Conn> {
    return new Promise((resolve, reject) => {
      // 取り消し済みなら、signal.reason で reject する
      signal.throwIfAborted();
      // 待ち受けが IPv4 なので、名前も IPv4 で引く
      const options = { ...clientOptions(i), host: to, port: this.port, family: 4 };
      const s = tls.connect(options);
      const abort = () => {
        s.destroy();
        reject(signal.reason);
      };
      const fail = (cause?: Error) => {
        signal.removeEventListener("abort", abort);
        s.destroy();
        reject(
          new ConflictError(
            "相手の PC に届きません。アドレスと、相手の PC の接続コードがまだ有効かを確かめてください",
            {
              cause: cause ?? new Error("TLS の接続ができる前に切れた"),
            },
          ),
        );
      };
      const closedEarly = () => fail();
      s.on("error", fail);
      s.once("close", closedEarly);
      s.once("secureConnect", () => {
        signal.removeEventListener("abort", abort);
        s.off("close", closedEarly);
        s.off("error", fail);
        resolve(conn(s));
      });
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  addresses(): { name: string; address: string }[] {
    return Object.entries(os.networkInterfaces()).flatMap(([name, infos]) =>
      (infos ?? [])
        .filter((a) => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254."))
        .map((a) => ({ name, address: a.address })),
    );
  }
}
