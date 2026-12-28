import { afterEach, describe, expect, test } from "bun:test";
import type { Channel } from "../../app/remote/channel";
import { type Listener, listen, socketPath, WebSocketDialer } from "./websocket";

// 手元のポートで待ち受けられない環境(縛りの中など)では飛ばす
const canListen = (() => {
  try {
    void Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }).stop(true);
    return true;
  } catch {
    return false;
  }
})();

type Accepted = { channel: Channel; login: string | undefined };

const listeners: Listener[] = [];
afterEach(async () => {
  for (const l of listeners.splice(0)) await l.close();
});

// 待ち受けを始め、つながった相手を順に受け取れるようにする
function start(): { port: number; accepted: () => Promise<Accepted>; count: () => number } {
  const queue: Accepted[] = [];
  const waiting: ((a: Accepted) => void)[] = [];
  let count = 0;
  const listener = listen({
    port: 0,
    onChannel(channel, login) {
      count++;
      const next = waiting.shift();
      if (next === undefined) queue.push({ channel, login });
      else next({ channel, login });
    },
  });
  listeners.push(listener);
  return {
    port: listener.port,
    count: () => count,
    accepted: () => {
      const a = queue.shift();
      return a === undefined ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(a);
    },
  };
}

const dialer = (port: number) => new WebSocketDialer(`ws://127.0.0.1:${port}`);

// n 通届くまで待つ
function messages(channel: Channel, n: number): Promise<string[]> {
  return new Promise((resolve) => {
    const got: string[] = [];
    channel.onMessage((text) => {
      got.push(text);
      if (got.length === n) resolve(got);
    });
  });
}

const closed = (channel: Channel) => new Promise<void>((resolve) => channel.onClose(resolve));

describe.skipIf(!canListen)("WebSocket の通信路", () => {
  test("両方の向きに、送った順で届く", async () => {
    const s = start();
    const client = await dialer(s.port).dial();
    const { channel: server } = await s.accepted();
    const atServer = messages(server, 3);
    const atClient = messages(client, 2);
    for (const text of ["1", "あ", "x".repeat(400 * 1024)]) client.send(text);
    for (const text of ["a", "b"]) server.send(text);
    expect(await atServer).toEqual(["1", "あ", "x".repeat(400 * 1024)]);
    expect(await atClient).toEqual(["a", "b"]);
  });

  test("受け手を結ぶ前に届いたものと、閉じたことは、結んだときに渡す", async () => {
    const s = start();
    const client = await dialer(s.port).dial();
    const { channel: server } = await s.accepted();
    client.send("先");
    client.send("後");
    client.close();
    await closed(server);
    expect(await messages(server, 2)).toEqual(["先", "後"]);
  });

  test("閉じると両側に 1 回だけ知らせ、そのあとの send は捨てる", async () => {
    const s = start();
    const client = await dialer(s.port).dial();
    const { channel: server } = await s.accepted();
    let count = 0;
    const atClient = new Promise<void>((resolve) =>
      client.onClose(() => {
        count++;
        resolve();
      }),
    );
    const atServer = closed(server);
    client.close();
    client.close();
    client.send("閉じたあと");
    await Promise.all([atClient, atServer]);
    expect(count).toBe(1);
  });

  test("大きすぎる 1 通を送った相手は切る", async () => {
    const s = start();
    const client = await dialer(s.port).dial();
    const gone = closed(client);
    client.send("x".repeat(1024 * 1024 + 1));
    await gone;
  });

  test("tailscale serve の付けた利用者名を渡し、無ければ undefined にする", async () => {
    const s = start();
    // DOM の型が勝つので、Bun の headers の指定を通すために読み替える
    const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
    const named = new BunWebSocket(`ws://127.0.0.1:${s.port}${socketPath}`, {
      headers: { "Tailscale-User-Login": "someone@example.com" },
    });
    expect((await s.accepted()).login).toBe("someone@example.com");
    named.close();
    await dialer(s.port).dial();
    expect((await s.accepted()).login).toBeUndefined();
  });

  test("Origin の付いた接続、違う道、WebSocket でない要求は断る", async () => {
    const s = start();
    const base = `http://127.0.0.1:${s.port}`;
    const upgrade = {
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": btoa("0123456789abcdef"), // 16 バイトなら何でもよい
    };
    const origin = await fetch(base + socketPath, { headers: { ...upgrade, Origin: "https://example.com" } });
    expect(origin.status).toBe(403);
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect((await fetch(base + socketPath)).status).toBe(426);
    expect(s.count()).toBe(0);
  });

  test("待ち受けが無ければ dial は投げる", async () => {
    const listener = listen({ port: 0, onChannel: () => {} });
    await listener.close();
    await expect(dialer(listener.port).dial()).rejects.toThrow("WebSocket でつなげません: ");
  });

  test("取り消すと dial は signal.reason で投げる", async () => {
    const s = start();
    const stop = new AbortController();
    const reason = new Error("やめた");
    const dialing = dialer(s.port).dial(stop.signal);
    stop.abort(reason);
    await expect(dialing).rejects.toBe(reason);
  });

  test("待ち受けを止めると、つながっている相手も切れる", async () => {
    const s = start();
    const client = await dialer(s.port).dial();
    const gone = closed(client);
    await listeners[0]?.close();
    await gone;
  });
});
