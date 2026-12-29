import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { ConflictError, ValidationError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { Recorder } from "../apptest/recorder";
import { settle } from "../apptest/settle";
import { type FakeConn, FakeClock, FakeNetwork, FakeTransport, Gate } from "./remotetest/fake";
import { Service } from "./service";

const unreachable =
  "いまの状態ではできません: 相手の PC に届きません。アドレスと、相手の PC の接続コードがまだ有効かを確かめてください";
const mismatched = "いまの状態ではできません: 接続コードを作成した PC と違います。アドレスを確かめてください";
const refused = "いまの状態ではできません: 相手の PC に断られました。相手の PC で新しい接続コードを作成してください";
const off = "いまの状態ではできません: リモート接続がオフです";
const payload = "届いた中身の目印";

let net: FakeNetwork;
let clock: FakeClock;
let randoms: number;
// ログに出てはいけないもの
let secrets: string[];
let logs: Mock<(...a: unknown[]) => void>[];

beforeEach(() => {
  net = new FakeNetwork();
  clock = new FakeClock();
  randoms = 0;
  secrets = [payload];
  logs = (["log", "info", "debug", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation(() => {}),
  );
});

// どのテストの失敗の場合でも、鍵、合言葉、コード、届いた中身をログに出していない
afterEach(() => {
  // Error の中身も見えるように、JSON ではなく Bun.inspect で文字列にする
  const out = Bun.inspect(
    logs.flatMap((l) => l.mock.calls),
    { depth: Infinity },
  );
  for (const l of logs) l.mockRestore();
  for (const s of [...secrets, ...net.identities.map((i) => i.key)]) expect(out).not.toContain(s);
});

function pc(host: string) {
  const transport = new FakeTransport(net, host);
  const events = new Recorder();
  const service = new Service({
    transport,
    publisher: events,
    now: clock.now,
    random: (bytes) => new Uint8Array(bytes).fill(++randoms),
    name: `${host} の名前`,
    after: clock.after,
  });
  service.start();
  return { host, address: remote.newAddress(host), transport, events, service };
}

type PC = ReturnType<typeof pc>;

const names = (p: PC) => p.service.status().peers.map((peer) => peer.name);

async function issue(p: PC): Promise<remote.Code> {
  await p.service.issueCode();
  const text = p.service.status().code;
  if (text === undefined) throw new Error("コードが無い");
  const code = remote.parseCode(text);
  secrets.push(text, code.secret);
  return code;
}

async function connected(): Promise<{ a: PC; b: PC }> {
  const a = pc("a");
  const b = pc("b");
  await b.service.connect(a.address, await issue(a));
  return { a, b };
}

async function fails(p: Promise<unknown>, message: string): Promise<void> {
  const e = await p.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(ConflictError);
  expect((e as Error).message).toBe(message);
}

const lastLink = () => {
  const link = net.links.at(-1);
  if (link === undefined) throw new Error("接続が無い");
  return link;
};

// 手順を持たない、生の相手。テストが 1 行ずつ送る。
async function raw(to: PC, o: { anonymous?: boolean } = {}) {
  const transport = new FakeTransport(net, "raw");
  transport.anonymous = o.anonymous ?? false;
  const conn = await transport.dial(transport.createIdentity(), to.address, new AbortController().signal);
  const received: string[] = [];
  conn.start((line) => received.push(line));
  const send = async (v: unknown) => {
    conn.send(typeof v === "string" ? v : JSON.stringify(v));
    await settle();
  };
  return { conn, received, send, accepted: lastLink().accepted };
}

// 合言葉を見ない、生の待ち受け。reply は、届いた 1 通への返事。
async function rawHost(reply: (type: string, conn: FakeConn) => unknown) {
  const transport = new FakeTransport(net, "raw");
  const identity = transport.createIdentity();
  await transport.listen(identity, (c) => {
    const conn = c as FakeConn;
    conn.start((line) => {
      const answer = reply((JSON.parse(line) as { type: string }).type, conn);
      if (answer !== undefined) conn.send(JSON.stringify(answer));
    });
  });
  const code = remote.newCode(transport.fingerprint(identity), new Uint8Array(16).fill(200));
  secrets.push(code.secret, remote.formatCode(code));
  return { code, address: remote.newAddress("raw") };
}

const hello = (protocols: readonly number[]) => ({ type: "hello", protocols, name: "生の PC" });
const answer = (type: string) => (type === "pair" ? { type: "paired" } : type === "hello" ? hello([1]) : undefined);

describe("つなぐ", () => {
  test("コードを出して入れると、両側に相手の名前が出る", async () => {
    const { a, b } = await connected();
    expect(names(a)).toEqual(["b の名前"]);
    expect(names(b)).toEqual(["a の名前"]);
    expect(a.service.status().peers[0]?.fingerprint).toBe(b.transport.fingerprint(net.identities[1]));
  });

  test("使ったコードと作り直す前のコードは通らず、出した側は 1 行も送らない", async () => {
    const a = pc("a");
    const first = await issue(a);
    await pc("b").service.connect(a.address, first);
    const c = pc("c");
    await fails(c.service.connect(a.address, first), "いまの状態ではできません: 相手の PC に届きません");

    const second = await issue(a);
    await fails(c.service.connect(a.address, first), refused);
    expect(lastLink().accepted.sent).toEqual([]);

    const third = await issue(a);
    await fails(c.service.connect(a.address, second), refused);
    expect(lastLink().accepted.sent).toEqual([]);
    await c.service.connect(a.address, third);
    expect(names(a)).toEqual(["b の名前", "c の名前"]);
  });

  test("期限の切れたコードは、時計のタイマーが遅れていても通らない", async () => {
    const a = pc("a");
    const code = await issue(a);
    clock.jump(remote.codeLifetimeMs);
    await fails(pc("b").service.connect(a.address, code), refused);
    expect(lastLink().accepted.sent).toEqual([]);
  });

  test("同じコードを 2 台が同時に使うと、通るのは 1 台", async () => {
    const a = pc("a");
    const code = await issue(a);
    const b_c = [pc("b"), pc("c")];
    const results = await Promise.allSettled(b_c.map((p) => p.service.connect(a.address, code)));
    expect(results.map((r) => r.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(names(a)).toHaveLength(1);
    const loser = results.findIndex((r) => r.status === "rejected");
    const loserFingerprint = b_c[loser].transport.fingerprint(net.identities[loser + 1]);
    expect(net.links.find((l) => l.accepted.peer === loserFingerprint)?.accepted.sent).toEqual([]);
  });

  test.each([
    ["指紋の無い相手", true, (secret: string) => ({ type: "pair", version: 1, secret })],
    ["違う合言葉", false, () => ({ type: "pair", version: 1, secret: payload })],
    ["version が 2 の pair", false, (secret: string) => ({ type: "pair", version: 2, secret })],
    ["1 通目が hello", false, () => hello([1])],
    ["1 通目が ping", false, () => ({ type: "ping" })],
    ["JSON でない行", false, () => payload],
  ])("%s は 1 行も送らずに切り、そのあと正しい相手はつながる", async (_, anonymous, first) => {
    const a = pc("a");
    const code = await issue(a);
    const peer = await raw(a, { anonymous });
    await peer.send(first(code.secret));
    expect(peer.accepted.sent).toEqual([]);
    expect(peer.accepted.isClosed).toBe(true);
    expect(names(a)).toEqual([]);
    await pc("b").service.connect(a.address, code);
    expect(names(a)).toEqual(["b の名前"]);
  });

  test("出した側は、番号が合わない相手に hello を返してから切る", async () => {
    const a = pc("a");
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send(hello([2]));
    expect(peer.received.map((line) => (JSON.parse(line) as { type: string }).type)).toEqual(["paired", "hello"]);
    expect(peer.conn.isClosed).toBe(true);
    expect(names(a)).toEqual([]);
  });

  test("照合の前の壊れた行はログに出さず、照合のあとの壊れた行は 1 回だけ警告する", async () => {
    const calls = () => logs.map((l) => l.mock.calls.length);
    const a = pc("a");
    const code = await issue(a);
    await (await raw(a)).send(payload);
    expect(calls()).toEqual([0, 0, 0, 0, 0]);

    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send(payload);
    expect(peer.conn.isClosed).toBe(true);
    // log, info, debug, warn, error の順
    expect(calls()).toEqual([0, 0, 0, 1, 0]);
  });

  test("入れた側は、相手の指紋がコードと違えば 1 行も送らない", async () => {
    const a = pc("a");
    const c = pc("c");
    const code = await issue(a);
    await issue(c);
    await fails(pc("b").service.connect(c.address, code), mismatched);
    expect(lastLink().dialed.sent).toEqual([]);
    expect(lastLink().dialed.isClosed).toBe(true);
  });

  test("自分のコードは、つなぎに行かずに断る", async () => {
    const a = pc("a");
    const code = await issue(a);
    const e = await a.service.connect(a.address, code).catch((err: unknown) => err);
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as Error).message).toBe(
      "入力が正しくありません: この PC で作成した接続コードです。相手の PC で入力してください",
    );
    expect(a.transport.dials).toBe(0);
  });

  test("paired の前に切れたら、断られたと伝える", async () => {
    const host = await rawHost((_, conn) => conn.close());
    await fails(pc("b").service.connect(host.address, host.code), refused);
  });

  test.each([
    [[2], "いまの状態ではできません: この PC の tsumugi を更新してください"],
    [[], "いまの状態ではできません: 相手の PC の tsumugi を更新してください"],
  ])("相手の番号が %p なら、更新する側を伝えて切る", async (protocols, message) => {
    const host = await rawHost((type) => (type === "hello" ? hello(protocols) : answer(type)));
    const b = pc("b");
    await fails(b.service.connect(host.address, host.code), message);
    expect(lastLink().dialed.isClosed).toBe(true);
    expect(names(b)).toEqual([]);
  });

  test("オフのあいだは、コードを作れず、つなぎにも行かない", async () => {
    const a = pc("a");
    const code = await issue(a);
    const b = pc("b");
    b.service.stop();
    await fails(b.service.issueCode(), off);
    await fails(b.service.connect(a.address, code), off);
    expect(b.transport.dials).toBe(0);
  });
});

describe("待ち受け", () => {
  test("オンにしただけでは待ち受けず、鍵も作らない", () => {
    const a = pc("a");
    expect(net.listeners.size).toBe(0);
    expect(net.identities).toEqual([]);
    expect(a.service.status()).toEqual({ code: undefined, addresses: [], peers: [] });
  });

  test("コードを作ると待ち受け、10 分でやめる", async () => {
    const a = pc("a");
    await issue(a);
    expect([...net.listeners.keys()]).toEqual(["a"]);
    expect(a.service.status().addresses).toEqual([{ name: "en0", address: "a" }]);
    await clock.advance(remote.codeLifetimeMs - 1);
    expect(net.listeners.size).toBe(1);
    await clock.advance(1);
    expect(net.listeners.size).toBe(0);
    expect(a.service.status()).toEqual({ code: undefined, addresses: [], peers: [] });
  });

  test("期限のタイマーが遅れても、切れたコードは出さず、つなぎに来た相手を切って待ち受けをやめる", async () => {
    const a = pc("a");
    await issue(a);
    const published = a.events.events().length;
    clock.jump(remote.codeLifetimeMs - 1);
    expect(a.service.status().code).toBeDefined();
    clock.jump(1);
    expect(a.service.status()).toEqual({ code: undefined, addresses: [], peers: [] });
    // status は、状態を変えず、知らせも出さない
    expect(net.listeners.size).toBe(1);
    expect(a.events.events()).toHaveLength(published);

    const peer = await raw(a);
    expect(peer.accepted.isClosed).toBe(true);
    expect(peer.accepted.sent).toEqual([]);
    expect(net.listeners.size).toBe(0);
    expect(clock.pending).toBe(0);
    expect(a.events.events()).toHaveLength(published + 1);
  });

  test("コードが使われると待ち受けをやめ、入れた側は待ち受けない", async () => {
    const { a } = await connected();
    expect(net.listeners.size).toBe(0);
    expect(a.service.status().code).toBeUndefined();
  });

  test("続けて作り直しても、順に待ち受け直す", async () => {
    const a = pc("a");
    await Promise.all([a.service.issueCode(), a.service.issueCode()]);
    expect(net.listeners.size).toBe(1);
    expect(clock.pending).toBe(1);
  });

  test("ポートが使えなければ投げてコードを残さず、空けば試せる", async () => {
    const a = pc("a");
    await issue(a);
    a.transport.busy = true;
    await fails(a.service.issueCode(), "いまの状態ではできません: ポート 28460 で待ち受けられません");
    expect(a.service.status().code).toBeUndefined();
    expect(clock.pending).toBe(0);
    a.transport.busy = false;
    await issue(a);
  });
});

describe("入れた側の上限", () => {
  async function ready() {
    const a = pc("a");
    const code = await issue(a);
    const b = pc("b");
    // 出した側のコードの期限のタイマー
    const timers = clock.pending;
    return { a, b, code, timers };
  }

  test("dial が 10 秒返らなければ取り消し、届かないと伝える", async () => {
    const { a, b, code, timers } = await ready();
    b.transport.dialGate = new Gate();
    const failed = fails(b.service.connect(a.address, code), unreachable);
    await clock.advance(10_000);
    await failed;
    expect(net.open).toBe(0);
    expect(clock.pending).toBe(timers);
    expect(names(b)).toEqual([]);
  });

  test("取り消したあとで返った dial の接続は、何も送らずに閉じる", async () => {
    const { a, b, code } = await ready();
    const gate = new Gate();
    b.transport.dialGate = gate;
    b.transport.ignoreAbort = true;
    const failed = fails(b.service.connect(a.address, code), unreachable);
    await clock.advance(10_000);
    gate.open();
    await failed;
    await settle();
    expect(lastLink().dialed.sent).toEqual([]);
    expect(net.open).toBe(0);
    expect(names(b)).toEqual([]);
  });

  test.each([
    ["paired", () => undefined],
    ["相手の hello", (type: string) => (type === "pair" ? { type: "paired" } : undefined)],
  ])("%s が 10 秒来なければ接続を閉じ、断られたと伝える", async (_, reply) => {
    const host = await rawHost(reply);
    const b = pc("b");
    const failed = fails(b.service.connect(host.address, host.code), refused);
    await clock.advance(9_999);
    expect(net.open).toBe(2);
    await clock.advance(1);
    await failed;
    expect(net.open).toBe(0);
    expect(clock.pending).toBe(0);
    expect(names(b)).toEqual([]);
  });

  test("出した側は、照合のあと hello が 10 秒来なければ切る", async () => {
    const a = pc("a");
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await clock.advance(10_000);
    expect(net.open).toBe(0);
    expect(clock.pending).toBe(0);
  });
});

describe("つながったあと", () => {
  test("ping を送り合い、つながったままになる", async () => {
    const { a, b } = await connected();
    await clock.advance(5 * 60_000);
    expect(names(a)).toEqual(["b の名前"]);
    expect(names(b)).toEqual(["a の名前"]);
  });

  test("45 秒何も来ないと切れて一覧から消え、つなぎ直さない", async () => {
    const host = await rawHost(answer);
    const b = pc("b");
    await b.service.connect(host.address, host.code);
    await clock.advance(15_000);
    expect(lastLink().dialed.sent.at(-1)).toBe('{"type":"ping"}');
    lastLink().accepted.send('{"type":"ping"}');
    await clock.advance(44_999);
    expect(names(b)).toEqual(["生の PC"]);
    await clock.advance(1);
    expect(names(b)).toEqual([]);
    expect(net.open).toBe(0);
    expect(clock.pending).toBe(0);
    await clock.advance(60_000);
    expect(b.transport.dials).toBe(1);
  });

  test("相手が切ると一覧から消える", async () => {
    const { a, b } = await connected();
    b.service.stop();
    await settle();
    expect(names(a)).toEqual([]);
    expect(clock.pending).toBe(0);
  });

  test("置き換えた相手は、つながった順の最後に並ぶ", async () => {
    const { a, b } = await connected();
    await pc("c").service.connect(a.address, await issue(a));
    await b.service.connect(a.address, await issue(a));
    await settle();
    expect(names(a)).toEqual(["c の名前", "b の名前"]);
  });

  test("同じ相手がつなぎ直すと行は 1 つのままで、古い接続が切れても消えない", async () => {
    const { a, b } = await connected();
    const old = lastLink();
    await b.service.connect(a.address, await issue(a));
    await settle();
    expect(old.accepted.isClosed).toBe(true);
    expect(old.dialed.isClosed).toBe(true);
    expect(names(a)).toEqual(["b の名前"]);
    expect(names(b)).toEqual(["a の名前"]);
    expect(net.open).toBe(2);
  });
});

describe("オフ", () => {
  function nothingLeft(p: PC) {
    expect(p.service.status()).toEqual({ code: undefined, addresses: [], peers: [] });
    expect(net.open).toBe(0);
    expect(net.listeners.size).toBe(0);
  }

  test("listen の途中なら、あとから開いた待ち受けを閉じて投げる", async () => {
    const a = pc("a");
    const gate = new Gate();
    a.transport.listenGate = gate;
    const failed = fails(a.service.issueCode(), off);
    const queued = fails(a.service.issueCode(), off);
    await settle();
    a.service.stop();
    gate.open();
    await failed;
    await queued;
    nothingLeft(a);
    expect(clock.pending).toBe(0);
  });

  test("listen の途中でオフにしたら、待ち受けに失敗してもオフと伝える", async () => {
    const a = pc("a");
    const gate = new Gate();
    a.transport.listenGate = gate;
    a.transport.busy = true;
    const failed = fails(a.service.issueCode(), off);
    await settle();
    a.service.stop();
    gate.open();
    await failed;
  });

  test("dial の途中なら、取り消して投げる", async () => {
    const a = pc("a");
    const code = await issue(a);
    const b = pc("b");
    b.transport.dialGate = new Gate();
    const failed = fails(b.service.connect(a.address, code), off);
    b.service.stop();
    // 出した側のコードの期限のタイマーだけが残る
    expect(clock.pending).toBe(1);
    await failed;
    expect(net.links).toEqual([]);
  });

  // dial が返ってから connect が続きを始めるまでのあいだに止められても、漏れがない。
  // 何段目がその間に当たるかは決め打ちにせず、続きが始まったあとの段も流す
  test.each([0, 1, 2, 3, 4, 5, 6])(
    "dial が返る間際(%i 段あと)でオフにしたら、そのあと何も送らず何も残さない",
    async (depth) => {
      const a = pc("a");
      const code = await issue(a);
      const b = pc("b");
      const dial = b.transport.dial.bind(b.transport);
      let sentAtStop: string[] | undefined;
      b.transport.dial = async (...args) => {
        const conn = await dial(...args);
        let later = Promise.resolve();
        for (let i = 0; i < depth; i++) later = later.then(() => {});
        void later.then(() => {
          sentAtStop = [...conn.sent];
          b.service.stop();
        });
        return conn;
      };
      await fails(b.service.connect(a.address, code), off);
      await settle();
      expect(sentAtStop).toBeDefined();
      expect(lastLink().dialed.sent).toEqual(sentAtStop!);
      expect(b.service.status()).toEqual({ code: undefined, addresses: [], peers: [] });
      expect(net.open).toBe(0);
      // pair を送る前に止めたなら、出した側のコードの期限のタイマーだけが残る。送ったあとなら、コードは使われている
      expect(clock.pending).toBe(sentAtStop?.length === 0 ? 1 : 0);
    },
  );

  test("paired 待ちなら、接続を閉じて投げる", async () => {
    const host = await rawHost(() => undefined);
    const b = pc("b");
    const failed = fails(b.service.connect(host.address, host.code), off);
    await settle();
    b.service.stop();
    expect(clock.pending).toBe(0);
    await failed;
    await settle();
    expect(net.open).toBe(0);
  });

  test("接続中でも、待ち受け中でも、すぐに全部捨て、次は別の鍵になる", async () => {
    const { a } = await connected();
    const before = await issue(a);
    a.service.stop();
    expect(a.service.status()).toEqual({ code: undefined, addresses: [], peers: [] });
    expect(net.listeners.size).toBe(0);
    await settle();
    nothingLeft(a);
    expect(clock.pending).toBe(0);
    a.service.start();
    expect((await issue(a)).fingerprint).not.toBe(before.fingerprint);
  });
});

test("コード、相手、オフで変わるたびに RemoteChanged を発行する", async () => {
  const a = pc("a");
  const b = pc("b");
  const count = (p: PC) => p.events.events().filter((e) => e.type === "RemoteChanged").length;
  const code = await issue(a);
  expect(count(a)).toBe(1);
  await b.service.connect(a.address, code);
  // コードを使った、相手が増えた
  expect(count(a)).toBe(3);
  expect(count(b)).toBe(1);
  b.service.stop();
  await settle();
  expect(count(a)).toBe(4);
  expect(count(b)).toBe(2);
});
