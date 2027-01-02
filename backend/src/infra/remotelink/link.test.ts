import { afterEach, describe, expect, spyOn, test } from "bun:test";
import net from "node:net";
import os from "node:os";
import { duplexPair, type Duplex } from "node:stream";
import tls from "node:tls";
import type { Conn } from "../../app/remote/transport";
import { ConflictError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { newAddress } from "../../domain/remote/remote";
import { createIdentity, fingerprint } from "./certificate";
import { impersonate, impersonateServer } from "./impostor.test";
import { clientOptions, conn, serverOptions, Tls, wideLine } from "./link";

const serverID = createIdentity();
const clientID = createIdentity();
const otherID = createIdentity();

const unreachable =
  "いまの状態ではできません: 相手の PC に届きません。アドレスと、相手の PC の接続コードがまだ有効かを確かめてください";

// テストで開いたものは、まとめて閉じる。
let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanups) f();
  cleanups = [];
});

// 届いた順に取り出す列。next は、次の 1 つが来るまで待つ。
function queue<T>() {
  const items: T[] = [];
  const waiting: ((v: T) => void)[] = [];
  let count = 0;
  return {
    push(v: T) {
      count++;
      const w = waiting.shift();
      if (w) w(v);
      else items.push(v);
    },
    next(): Promise<T> {
      const v = items.shift();
      if (v !== undefined) return Promise.resolve(v);
      return new Promise((resolve) => waiting.push(resolve));
    },
    get count() {
      return count;
    },
  };
}

function closed(s: Duplex): Promise<void> {
  return new Promise((resolve) => s.once("close", () => resolve()));
}

// サーバー 1 つと、そこにつなぐ生のストリーム。refused は、サーバーがその接続を断って閉じたときに終わる。
type Server = {
  readonly accepted: ReturnType<typeof queue<Conn>>;
  wire(): Promise<{ stream: Duplex; refused: Promise<void> }>;
};

// メモリの中のつなぎ。本体と同じ指定と包み方を使う。
async function memory(now?: () => number): Promise<Server> {
  const accepted = queue<Conn>();
  return {
    accepted,
    wire() {
      // 本物の TCP のソケットと同じく、相手が閉じたら自分も閉じる
      const [near, far] = duplexPair({ allowHalfOpen: false });
      const s = new tls.TLSSocket(far, { isServer: true, ...serverOptions(serverID) });
      s.on("error", () => {});
      s.once("secure", () => accepted.push(conn(s, now)));
      near.on("error", () => {});
      cleanups.push(() => {
        s.destroy();
        near.destroy();
      });
      return Promise.resolve({ stream: near, refused: closed(s) });
    },
  };
}

// 127.0.0.1 の空きポート。
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

// 本物の TCP の接続。つながってから返す。
function connectTCP(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    cleanups.push(() => s.destroy());
    s.once("error", reject);
    s.once("connect", () => {
      s.off("error", reject);
      s.on("error", () => {});
      resolve(s);
    });
  });
}

async function listening(confirmMs?: number) {
  const port = await freePort();
  const link = new Tls({ port, host: "127.0.0.1", ...(confirmMs === undefined ? {} : { confirmMs }) });
  const accepted = queue<Conn>();
  const handle = await link.listen(serverID, (c) => {
    cleanups.push(() => c.close());
    accepted.push(c);
  });
  cleanups.push(() => handle.close());
  return { port, link, accepted, handle };
}

async function real(): Promise<Server> {
  const { port, accepted } = await listening();
  return {
    accepted,
    async wire() {
      const stream = await connectTCP(port);
      return { stream, refused: closed(stream) };
    },
  };
}

// 生のストリームの上で TLS をつなぐ。
function handshake(stream: Duplex, options: tls.ConnectionOptions): tls.TLSSocket {
  const s = tls.connect({ ...options, socket: stream });
  s.on("error", () => {});
  cleanups.push(() => s.destroy());
  return s;
}

// 正しいクライアントでつないだ両側。
async function pair(server: Server) {
  const { stream } = await server.wire();
  const socket = handshake(stream, clientOptions(clientID));
  await new Promise<void>((resolve) => socket.once("secureConnect", () => resolve()));
  const client = conn(socket);
  const accepted = await server.accepted.next();
  return { server: accepted, client, socket };
}

function receive(c: Conn) {
  const lines = queue<string>();
  c.start((line) => lines.push(line));
  return lines;
}

function canListen(): Promise<boolean> {
  return freePort().then(
    () => true,
    () => false,
  );
}

// CI では飛ばさずに落とす。
const cannotListen = !process.env["CI"] && !(await canListen());

function rows(open: () => Promise<Server>) {
  test("正しい証明書なら、互いの指紋が分かり、TLS 1.3 で 1 行ずつ往復できる", async () => {
    const { server, client, socket } = await pair(await open());
    expect(server.peer).toBe(fingerprint(clientID));
    expect(client.peer).toBe(fingerprint(serverID));
    expect(socket.getProtocol()).toBe("TLSv1.3");

    const atServer = receive(server);
    const atClient = receive(client);
    client.send("いち");
    expect(await atServer.next()).toBe("いち");
    server.send("に");
    expect(await atClient.next()).toBe("に");
  });

  test("証明書の無い相手は、指紋が無い", async () => {
    const server = await open();
    const { stream } = await server.wire();
    handshake(stream, { rejectUnauthorized: false, minVersion: "TLSv1.3" });
    expect((await server.accepted.next()).peer).toBeUndefined();
  });

  test("知らない証明書の相手は、その証明書の指紋になる", async () => {
    const server = await open();
    const { stream } = await server.wire();
    handshake(stream, clientOptions(otherID));
    expect((await server.accepted.next()).peer).toBe(fingerprint(otherID));
  });

  test("前の接続の session を渡されても再開せず、相手の指紋は今の証明書のもの", async () => {
    const server = await open();
    let session: Buffer | undefined;
    const first = handshake((await server.wire()).stream, clientOptions(clientID));
    first.on("session", (s: Buffer) => (session = s));
    const firstLines = receive(conn(first));
    // チケットは中身より先に届くので、行が届けば受け取り終えている
    (await server.accepted.next()).send("届いた");
    await firstLines.next();

    const options = { ...clientOptions(otherID), ...(session === undefined ? {} : { session }) };
    const second = handshake((await server.wire()).stream, options);
    await new Promise<void>((resolve) => second.once("secureConnect", () => resolve()));
    expect(second.isSessionReused()).toBe(false);
    expect((await server.accepted.next()).peer).toBe(fingerprint(otherID));
  });

  test("TLS 1.2 だけの相手は受け付けない", async () => {
    const server = await open();
    const { stream, refused } = await server.wire();
    handshake(stream, { ...clientOptions(clientID), minVersion: "TLSv1.2", maxVersion: "TLSv1.2" });
    await refused;
    expect(server.accepted.count).toBe(0);
  });

  test("平文で話しかける相手は受け付けずに切る", async () => {
    const server = await open();
    const { stream, refused } = await server.wire();
    stream.resume();
    stream.write("GET / HTTP/1.1\r\nHost: x\r\n\r\n");
    await refused;
    expect(server.accepted.count).toBe(0);
  });

  test("他人の証明書を自分の鍵で名乗る相手は受け付けない", async () => {
    const server = await open();
    const { stream, refused } = await server.wire();
    impersonate(stream, clientID.cert, otherID.key, "偽物");
    await refused;
    expect(server.accepted.count).toBe(0);

    // 同じクライアントでも、鍵が合っていれば受け付ける
    const honest = await server.wire();
    impersonate(honest.stream, clientID.cert, clientID.key, "本物");
    const accepted = await server.accepted.next();
    expect(accepted.peer).toBe(fingerprint(clientID));
    expect(await receive(accepted).next()).toBe("本物");
  });

  test("start の前に届いた行は、start のあとに順に渡る", async () => {
    const { server, client } = await pair(await open());
    client.send("a");
    client.send("b");
    const lines = receive(server);
    client.send("c");
    expect([await lines.next(), await lines.next(), await lines.next()]).toEqual(["a", "b", "c"]);
  });

  test("細切れに届いても 1 行になる", async () => {
    const { server, socket } = await pair(await open());
    const lines = receive(server);
    const bytes = Buffer.from("あい\nう\n");
    for (const b of bytes) socket.write(Buffer.from([b]));
    expect([await lines.next(), await lines.next()]).toEqual(["あい", "う"]);
  });

  test("widen の前は、1 KiB を超えると改行を待たずに切る", async () => {
    const { server, client, socket } = await pair(await open());
    const lines = receive(server);
    receive(client);
    client.send("a".repeat(1024));
    expect((await lines.next()).length).toBe(1024);
    socket.write("a".repeat(1025));
    await server.closed;
    expect(lines.count).toBe(1);
  });

  test("trust だけでは、1 KiB の上限は変わらない", async () => {
    const { server, client } = await pair(await open());
    const lines = receive(server);
    receive(client);
    server.trust();
    client.send("a".repeat(1025));
    await server.closed;
    expect(lines.count).toBe(0);
  });

  test("widen のあとは、64 KiB まで受け、超えると改行を待たずに切る", async () => {
    const { server, client, socket } = await pair(await open());
    const lines = receive(server);
    receive(client);
    server.widen();
    client.send("a".repeat(65_536));
    expect((await lines.next()).length).toBe(65_536);
    socket.write("a".repeat(65_537));
    await server.closed;
    expect(lines.count).toBe(1);
  });

  test("上限を超えた行は、改行まで一度に届いても渡さない", async () => {
    const { server, client } = await pair(await open());
    const lines = receive(server);
    receive(client);
    client.send("a".repeat(1025));
    await server.closed;
    expect(lines.count).toBe(0);
  });

  // 入れた側には、出した側の hello のすぐ後ろに、大きい行が続けて届くことがある
  test("行を受けた中で widen すると、同じかたまりで続く大きい行も読める", async () => {
    const { server, socket } = await pair(await open());
    const lines = queue<number>();
    server.start((line) => {
      lines.push(line.length);
      server.widen();
    });
    socket.write(`hello\n${"a".repeat(2000)}\n`);
    expect([await lines.next(), await lines.next()]).toEqual([5, 2000]);
  });

  test("close のあとは、届いていた行も渡さない", async () => {
    const { server, socket } = await pair(await open());
    const lines = queue<string>();
    server.start((line) => {
      lines.push(line);
      server.close();
    });
    socket.write("a\nb\n");
    await server.closed;
    expect(lines.count).toBe(1);
  });

  test("10 秒の区切りの中で 1,000 通までは全部届き、1,001 通目は渡さずに切る", async () => {
    const { server, client } = await pair(await open());
    const lines = receive(server);
    receive(client);
    for (let i = 0; i < 1001; i++) client.send(String(i));
    await server.closed;
    expect(lines.count).toBe(1000);
  });

  test("6 MB をまとめて送っても、読む相手なら切れずに全部届く", async () => {
    const { server, client } = await pair(await open());
    server.widen();
    const lines = receive(server);
    receive(client);
    const line = "a".repeat(60_000);
    for (let i = 0; i < 100; i++) client.send(line);
    for (let i = 0; i < 100; i++) expect((await lines.next()).length).toBe(60_000);
  });

  test("finish は、直前に送った行を届けてから切る", async () => {
    const { server, client } = await pair(await open());
    receive(server);
    const lines = receive(client);
    server.send("bye");
    server.finish();
    expect(await lines.next()).toBe("bye");
    await client.closed;
    await server.closed;
  });

  test("finish は、相手が読まなくても切る", async () => {
    const { server } = await pair(await open());
    server.send("bye");
    server.finish();
    await server.closed;
  });
}

describe("メモリの中のつなぎ", () => {
  rows(memory);

  test("通数は、区切りの最初の行から 10 秒がたつと数え直す", async () => {
    let time = 0;
    const { server, client } = await pair(await memory(() => time));
    const lines = receive(server);
    receive(client);
    async function deliver(n: number) {
      for (let i = 0; i < n; i++) client.send("x");
      for (let i = 0; i < n; i++) await lines.next();
    }

    await deliver(1);
    // 次の区切りは、10 秒の倍数ではなく、ここから始まる
    time = 15_000;
    await deliver(1000);
    time = 25_000;
    await deliver(1);
    time = 34_999;
    await deliver(999);
    client.send("x");
    await server.closed;
    expect(lines.count).toBe(2001);
  });

  // メモリの中では相手が読まなくても中身が溜まるので、続けて送って上限を超えさせる
  test("送りが 8 MiB を超えてたまると、投げずに切る", async () => {
    const { server } = await pair(await memory());
    // 約 9 MB。文字数では 8 MiB に届かないので、バイトで数えていないと切れない
    const line = "あ".repeat(20_000);
    for (let i = 0; i < 150; i++) server.send(line);
    await server.closed;
  });
});

describe("本物の待ち受け", () => {
  describe.skipIf(cannotListen)("どの相手も", () => {
    rows(real);
  });

  test.skipIf(cannotListen)("dial は、互いの指紋が分かる接続を返す", async () => {
    const { link, accepted } = await listening();
    const client = await link.dial(clientID, newAddress("127.0.0.1"), new AbortController().signal);
    cleanups.push(() => client.close());
    const server = await accepted.next();
    expect(client.peer).toBe(fingerprint(serverID));
    expect(server.peer).toBe(fingerprint(clientID));

    const lines = receive(server);
    client.send("いち");
    expect(await lines.next()).toBe("いち");
  });

  test.skipIf(cannotListen)("読まない相手に送り続けると、投げずに切る", async () => {
    const { server, socket } = await pair(await real());
    // 照合の時間切れで切れないようにする
    server.trust();
    let gone = false;
    void server.closed.then(() => (gone = true));
    const line = "a".repeat(60_000);
    // カーネルのバッファにも数 MB たまるので、余裕を持たせる
    for (let sent = 0; !gone && sent < 64 * 1024 * 1024; sent += line.length) {
      server.send(line);
      await new Promise((resolve) => setImmediate(resolve));
    }
    // 相手は一度も読み始めていない
    expect(socket.readableFlowing).not.toBe(true);
    await server.closed;
  });

  test.skipIf(cannotListen)("使われているポートでは待ち受けられない", async () => {
    const { port } = await listening();
    const second = new Tls({ port, host: "127.0.0.1" });
    const error = await second
      .listen(serverID, () => {})
      .then(
        (handle) => {
          handle.close();
          return undefined;
        },
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as Error).message).toBe(
      `いまの状態ではできません: ポート ${port} で待ち受けられません。ほかのアプリか、もう 1 つの tsumugi が使っていないか確かめてください`,
    );
    expect((error as Error).cause).toBeInstanceOf(Error);
  });

  test.skipIf(cannotListen)(
    "待ち受けていない相手には届かない",
    async () => {
      const link = new Tls({ port: await freePort() });
      const error = await link
        .dial(clientID, newAddress("127.0.0.1"), new AbortController().signal)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictError);
      expect((error as Error).message).toBe(unreachable);
      expect((error as Error).cause).toBeInstanceOf(Error);
      // Windows は、断られた接続を何度か試してから返す
    },
    20_000,
  );

  test.skipIf(cannotListen)("dial の途中で取り消すと、理由を投げて接続を残さない", async () => {
    // TCP はつながるが、TLS には答えないサーバー
    const sockets = queue<net.Socket>();
    const silent = net.createServer((s) => {
      s.on("error", () => {});
      s.resume();
      sockets.push(s);
    });
    cleanups.push(() => silent.close());
    const port = await freePort();
    await new Promise<void>((resolve) => silent.listen(port, "127.0.0.1", () => resolve()));

    const abort = new AbortController();
    const reason = new Error("やめる");
    const dialing = new Tls({ port }).dial(clientID, newAddress("127.0.0.1"), abort.signal);
    const accepted = await sockets.next();
    cleanups.push(() => accepted.destroy());
    const gone = closed(accepted);
    abort.abort(reason);

    await expect(dialing).rejects.toBe(reason);
    await gone;
  });

  test.skipIf(cannotListen)(
    "TLS を始めない接続と、trust しない接続は、時間が過ぎると切る。trust した接続は残る",
    async () => {
      const { port, accepted } = await listening(2000);
      const trusted = handshake(await connectTCP(port), clientOptions(clientID));
      const server = await accepted.next();
      server.trust();

      // 閉じるのを見逃さないように、つないだらすぐ待ち始める
      const silent = await connectTCP(port);
      silent.resume();
      const silentClosed = closed(silent);
      const untrusted = handshake(await connectTCP(port), clientOptions(otherID));
      untrusted.resume();
      const untrustedClosed = closed(untrusted);
      await accepted.next();
      await Promise.all([silentClosed, untrustedClosed]);

      // trust した接続は、あとの 2 本より先に始まったので、上限が残っていれば先に切れている
      const lines = receive(server);
      trusted.write("まだ使える\n");
      expect(await lines.next()).toBe("まだ使える");
    },
    20_000,
  );

  test.skipIf(cannotListen)("未確認の接続は 8 本までで、trust すると枠が空く", async () => {
    const { port, accepted } = await listening();
    const first = handshake(await connectTCP(port), clientOptions(clientID));
    first.resume();
    const server = await accepted.next();
    for (let i = 0; i < 7; i++) await connectTCP(port);

    const ninth = await connectTCP(port);
    ninth.resume();
    await closed(ninth);

    server.trust();
    handshake(await connectTCP(port), clientOptions(otherID));
    expect((await accepted.next()).peer).toBe(fingerprint(otherID));
  });

  test.skipIf(cannotListen)(
    "時間が過ぎて切った接続の枠は空き、新しい接続を受ける",
    async () => {
      const { port, accepted } = await listening(2000);
      const gone: Promise<void>[] = [];
      for (let i = 0; i < 8; i++) {
        const raw = await connectTCP(port);
        raw.resume();
        gone.push(closed(raw));
      }
      await Promise.all(gone);

      handshake(await connectTCP(port), clientOptions(clientID));
      expect((await accepted.next()).peer).toBe(fingerprint(clientID));
    },
    20_000,
  );

  test.skipIf(cannotListen)("つながった相手がいるまま、同じポートで待ち受け直せる", async () => {
    const { port, link, accepted, handle } = await listening();
    const first = handshake(await connectTCP(port), clientOptions(clientID));
    const server = await accepted.next();
    server.trust();
    handle.close();

    const again = queue<Conn>();
    const second = await link.listen(serverID, (c) => {
      cleanups.push(() => c.close());
      again.push(c);
    });
    cleanups.push(() => second.close());
    handshake(await connectTCP(port), clientOptions(otherID));
    expect((await again.next()).peer).toBe(fingerprint(otherID));

    const lines = receive(server);
    first.write("まだ使える\n");
    expect(await lines.next()).toBe("まだ使える");
  });

  test.skipIf(cannotListen)(
    "close は、待ち受けと trust していない接続を閉じ、trust した接続は残す",
    async () => {
      const { port, accepted, handle } = await listening();
      const trusted = handshake(await connectTCP(port), clientOptions(clientID));
      const server = await accepted.next();
      server.trust();
      const untrusted = await connectTCP(port);
      untrusted.resume();
      // この接続までがサーバーに届いてから閉じる
      handshake(await connectTCP(port), clientOptions(otherID));
      await accepted.next();

      handle.close();
      await closed(untrusted);

      const lines = receive(server);
      trusted.write("まだ使える\n");
      expect(await lines.next()).toBe("まだ使える");
      await expect(connectTCP(port)).rejects.toBeInstanceOf(Error);
    },
    20_000,
  );
});

// サーバーの証明書は、待ち受けにつなげば誰でも取れる。鍵を持たない偽のサーバーに、合言葉を渡さない。
describe("偽のサーバー", () => {
  // cert を名乗り signingKey で署名するサーバーに、本体の指定でつなぎ、握手の前から 1 行送っておく。
  function connectTo(cert: string, signingKey: string) {
    const [near, far] = duplexPair({ allowHalfOpen: false });
    const received = queue<string>();
    impersonateServer(far, cert, signingKey, (data) => received.push(data.toString()));
    const socket = handshake(near, clientOptions(clientID));
    let secured = 0;
    socket.on("secureConnect", () => secured++);
    socket.write("合言葉\n");
    return { socket, received, secured: () => secured };
  }

  test("コードを出した側の証明書を、別の鍵で名乗る相手には、何も送らずに切る", async () => {
    const { socket, received, secured } = connectTo(serverID.cert, otherID.key);
    // 通ってしまったときは、中身が届くほうで終わる
    await Promise.race([closed(socket), received.next()]);
    expect(secured()).toBe(0);
    expect(received.count).toBe(0);
  });

  test("同じ偽のサーバーでも、鍵が合っていれば握手が終わり、中身が届く", async () => {
    const { received, secured } = connectTo(serverID.cert, serverID.key);
    expect(await received.next()).toBe("合言葉\n");
    expect(secured()).toBe(1);
  });
});

test("finish は、相手が読まずに先に終わりを送ってきても切る", async () => {
  const [near, far] = duplexPair({ allowHalfOpen: false });
  const s = new tls.TLSSocket(far, { isServer: true, ...serverOptions(serverID) });
  const c = handshake(near, clientOptions(clientID));
  cleanups.push(() => s.destroy());
  await new Promise<void>((resolve) => c.once("secureConnect", () => resolve()));
  const server = conn(s);
  const ended = new Promise<void>((resolve) => s.once("end", () => resolve()));
  server.start(() => {});
  // 相手は暗号文を読まないので、流しきれない
  near.pause();
  // 送りの上限(8 MiB)に当たらない量
  server.send("a".repeat(8_000_000));
  c.end();
  await ended;
  server.finish();
  await server.closed;
});

test("取り消し済みの signal では、つながずに理由を投げる", async () => {
  const reason = new Error("やめた");
  const dialing = new Tls().dial(clientID, newAddress("127.0.0.1"), AbortSignal.abort(reason));
  await expect(dialing).rejects.toBe(reason);
});

test("addresses は、この PC の外から届く IPv4 だけを、つなぎ口の名前つきで返す", () => {
  const info = (address: string, family: "IPv4" | "IPv6", internal: boolean) =>
    ({ address, family, internal, netmask: "", mac: "", cidr: null }) as os.NetworkInterfaceInfo;
  const spy = spyOn(os, "networkInterfaces").mockReturnValue({
    lo0: [info("127.0.0.1", "IPv4", true)],
    en0: [info("fe80::1", "IPv6", false), info("192.168.1.10", "IPv4", false)],
    en1: [info("169.254.3.4", "IPv4", false)],
    vpn: [info("10.0.0.2", "IPv4", false)],
  });
  try {
    expect(new Tls().addresses()).toEqual([
      { name: "en0", address: "192.168.1.10" },
      { name: "vpn", address: "10.0.0.2" },
    ]);
  } finally {
    spy.mockRestore();
  }
});

// JSON で 1 文字が 6 バイトに膨らむ文字を、上限まで詰める
test("一番膨らむ送信の頼みも、1 通の上限に収まる", () => {
  const worst = "\u0001";
  // 見える文字が 1 つも無い文は送れないので、最後の 1 文字だけを見える文字にする
  const text = `${worst.repeat(remote.maxSendLength - 1)}😀`;
  const sendId = worst.repeat(64);
  expect(remote.isSend(text, sendId)).toBe(true);
  const request: remote.Message = {
    type: "request",
    id: Number.MAX_SAFE_INTEGER,
    operation: "send",
    agent: worst.repeat(128),
    text,
    sendId,
  };
  expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThanOrEqual(wideLine);
});
