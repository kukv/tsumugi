import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { settle } from "../apptest/settle";
import * as handshake from "./handshake";
import { channels, crypto, login, newSelf, World } from "./helpers.test";
import { Mailbox } from "./mailbox";

let w: World;
let logs: string;
const spies = (["info", "warn", "error"] as const).map((m) => spyOn(console, m));
beforeEach(() => {
  w = new World();
  logs = "";
  for (const s of spies) s.mockImplementation((...args: unknown[]) => void (logs += `${JSON.stringify(args)}\n`));
});
afterEach(() => w.host.setAccepting(false));

// 生の通信路でつなぎ、受ける側から届いたものと、切れたかを見る。
function raw(as: string | undefined = login) {
  const { client, server } = channels();
  const got: string[] = [];
  const seen = { closed: false, got, send: (m: unknown) => client.send(typeof m === "string" ? m : JSON.stringify(m)) };
  client.onMessage((t) => got.push(t));
  client.onClose(() => (seen.closed = true));
  w.host.accept(server, as);
  return seen;
}

const hello = (purpose: string, self = w.client) => ({
  t: "hello",
  v: 1,
  purpose,
  key: self.identity.publicKey,
  eph: crypto.ephemeral().publicKey,
  nonce: crypto.nonce(),
});

describe("認証", () => {
  test("許した相手はつながり、要求が届く", async () => {
    const c = await w.online();
    expect(w.states).toEqual(["connecting", "online 1"]);
    expect(await c.call("tree", undefined)).toEqual({ ok: true, value: "tree" });
  });

  test("認証の前の要求は流さずに切る", async () => {
    w.allow();
    const first = raw();
    first.send({ t: "req", id: "1", method: "send", params: {} });
    const afterHello = raw();
    afterHello.send(hello("connect"));
    afterHello.send({ t: "req", id: "1", method: "send", params: {} });
    await settle();
    expect([first.closed, afterHello.closed]).toEqual([true, true]);
    expect([w.endpoint.opened, w.endpoint.calls]).toEqual([0, []]);
  });

  test("許していない鍵は denied になり、Endpoint を開かない", async () => {
    w.connector().start();
    await settle();
    expect(w.states).toEqual(["connecting", "denied"]);
    expect(w.endpoint.opened).toBe(0);
  });

  test("ほかの鍵で署名した相手には、理由を返さずに切る", async () => {
    w.allow();
    const stolen = { crypto, identity: { ...newSelf().identity, publicKey: w.client.identity.publicKey } };
    w.connector({
      authenticate: (box) => handshake.connect(box, stolen, w.server.identity.publicKey),
    }).start();
    await settle();
    expect(w.states).toEqual(["connecting", "offline"]);
    expect(w.endpoint.opened).toBe(0);
  });

  test("つなぐ側は、記録と違う鍵の相手に署名を渡さずに切る", async () => {
    w.allow();
    const sent: string[] = [];
    w.tap = { up: (t) => (sent.push(t), [t]) };
    w.connector({
      authenticate: (box) => handshake.connect(box, w.client, newSelf().identity.publicKey),
    }).start();
    await settle();
    expect(w.states).toEqual(["connecting", "offline"]);
    expect(sent).toHaveLength(1);
  });

  test("相手の鍵を名乗るだけで署名できない者を、つながったとも断られたともみなさない", async () => {
    for (const ok of [true, false]) {
      const { client, server } = channels();
      const { nonce, eph } = hello("connect");
      server.onMessage((t) => {
        const m = JSON.parse(t) as { t: string };
        if (m.t === "hello") {
          server.send(JSON.stringify({ t: "hello", v: 1, key: w.server.identity.publicKey, eph, nonce }));
        } else server.send(JSON.stringify({ t: "result", ok, sig: newSelf().identity.sign("x") }));
      });
      const got = await handshake.connect(new Mailbox(client), w.client, w.server.identity.publicKey);
      expect(got).toEqual({ ok: false, reason: "signature" });
    }
  });

  test("前の接続の署名を使い回しても通らない", async () => {
    const sent: string[] = [];
    w.tap = { up: (t) => (sent.push(t), [t]) };
    const c = await w.online();
    c.close();
    await settle();
    expect(w.endpoint.opened).toBe(1);

    const replay = raw();
    for (const t of sent) replay.send(t);
    await settle();
    expect(replay.closed).toBe(true);
    // 受ける側の hello のほかは、何も返らない
    expect(replay.got).toHaveLength(1);
    expect(w.endpoint.opened).toBe(1);
  });

  test("ペアリングのときと利用者名が違うか、無ければ断る", async () => {
    for (const as of ["jiro@example.com", undefined]) {
      w = new World();
      w.login = as;
      await w.online();
      expect(w.states).toEqual(["connecting", "denied"]);
      expect(w.endpoint.opened).toBe(0);
    }
  });

  test("取り消すとその場で切れ、つなぎ直せない", async () => {
    const c = await w.online();
    await w.host.revoke(crypto.peerID(w.client.identity.publicKey));
    await settle();
    expect(w.states).toEqual(["connecting", "online 1", "connecting 1"]);
    expect(w.endpoint.closed).toBe(1);
    await w.clock.advance(1000);
    expect(w.states.at(-1)).toBe("denied 1");
    expect(w.endpoint.opened).toBe(1);
    expect(await c.call("tree", undefined).catch((e: Error) => e.message)).toBe("接続が切れているため、実行できません");
  });

  test("許可を確かめているあいだに取り消されたら、つながらない", async () => {
    w.allow();
    let release = (): void => {};
    const before = w.peers.items;
    w.peers.list = () => new Promise((r) => (release = () => r(before)));
    w.connector().start();
    await settle();
    await w.host.revoke(crypto.peerID(w.client.identity.publicKey));
    release();
    await settle();
    expect(w.endpoint.opened).toBe(0);
  });

  test("許可を消しているあいだにつながったものも、消したあとに切る", async () => {
    await w.online();
    let release = (): void => {};
    const remove = w.peers.delete.bind(w.peers);
    w.peers.delete = async (id) => {
      await new Promise<void>((r) => (release = r));
      await remove(id);
    };
    const revoked = w.host.revoke(crypto.peerID(w.client.identity.publicKey));
    await w.clock.advance(1000);
    expect(w.states.at(-1)).toBe("online 1");
    release();
    await revoked;
    await settle();
    expect(w.states.at(-1)).toBe("connecting 1");
    expect(w.endpoint.closed).toBe(2);
  });

  test("版が違えば incompatible になり、相手の版が分かる", async () => {
    w.host = w.newHost({ version: "2", boot: "b" });
    await w.online();
    expect(w.states).toEqual(["connecting", "incompatible 2"]);
    expect(w.endpoint.opened).toBe(0);
  });

  test("握手の版が違うときも incompatible になる", async () => {
    w.tap = { down: (t) => [t.replace('"v":1', '"v":2')] };
    await w.online();
    expect(w.states).toEqual(["connecting", "incompatible"]);
  });

  test("10 秒のあいだに終わらない握手は切る", async () => {
    const seen = raw();
    seen.send(hello("connect"));
    await w.clock.advance(9_999);
    expect(seen.closed).toBe(false);
    await w.clock.advance(1);
    expect(seen.closed).toBe(true);
  });

  test("認証の前の大きすぎる 1 通と、16 本を超える握手を断る", async () => {
    const big = raw();
    big.send("x".repeat(4097));
    await settle();
    expect(big.closed).toBe(true);
    const many = Array.from({ length: 17 }, () => raw());
    await settle();
    expect(many.map((s) => s.closed)).toEqual([...Array.from({ length: 16 }, () => false), true]);
  });

  test("受け付けがオフなら切り、オフにしたらつながっている接続も切る", async () => {
    await w.online();
    w.host.setAccepting(false);
    await settle();
    expect(w.endpoint.closed).toBe(1);
    const seen = raw();
    await settle();
    expect(seen.closed).toBe(true);
    expect(() => w.host.startPairing()).toThrow("いまの状態ではできません: リモート接続がオフです");
  });
});

describe("認証のあとの通信", () => {
  test("間の者が差し込んだもの、使い回したもの、書き換えたものは流れず、切れる", async () => {
    const cases: ((text: string) => string[])[] = [
      () => [JSON.stringify({ t: "req", id: "x", method: "send", params: {} })],
      (t) => [t, t],
      (t) => [`${t[0] === "A" ? "B" : "A"}${t.slice(1)}`],
    ];
    for (const [i, attack] of cases.entries()) {
      w = new World();
      const c = await w.online();
      w.tap.up = attack;
      void c.call("send", {}).catch(() => {});
      await settle();
      // 使い回しでは、元の 1 通だけが実行される
      expect(w.endpoint.calls).toHaveLength(i === 1 ? 1 : 0);
      expect(w.endpoint.closed).toBe(1);
    }
  });

  test("途中の 1 通を抜くと、次の 1 通で切れる", async () => {
    const c = await w.online();
    w.tap.up = () => [];
    void c.call("send", { text: "1" }).catch(() => {});
    await settle();
    w.tap.up = (t) => [t];
    void c.call("send", { text: "2" }).catch(() => {});
    await settle();
    expect(w.endpoint.calls).toEqual([]);
    expect(w.endpoint.closed).toBe(1);
  });

  test("要求の中身は、通信路にそのまま出ない", async () => {
    const seen: string[] = [];
    w.tap = { up: (t) => (seen.push(t), [t]), down: (t) => (seen.push(t), [t]) };
    const c = await w.online();
    await c.call("send", { text: "ひみつの会話" });
    const all = seen.map((t) => t + Buffer.from(t, "base64").toString()).join("");
    expect(all).not.toContain("ひみつ");
    expect(all).not.toContain("version");
  });
});

test("ログに、要求の中身、利用者名、秘密を残さない", async () => {
  const c = await w.online();
  w.endpoint.answer = () => Promise.resolve({ ok: true, value: "返事の中身" });
  await c.call("send", { text: "ひみつの会話" });
  w.login = "jiro@example.com";
  w.cut();
  await w.clock.advance(1000);
  expect(w.states.at(-1)).toBe("denied 1");
  expect(logs).toContain("login");
  for (const secret of ["ひみつ", "返事の中身", "example.com", w.client.identity.publicKey]) {
    expect(logs).not.toContain(secret);
  }
});
