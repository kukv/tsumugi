import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import type * as agent from "../../domain/agent/agent";
import { ConflictError, ValidationError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { Recorder } from "../apptest/recorder";
import { settle } from "../apptest/settle";
import {
  FakeCatalog,
  type FakeConn,
  FakeClock,
  FakeNetwork,
  FakeTransport,
  Gate,
  MemoryLock,
  MemoryRepository,
} from "./remotetest/fake";
import { Service } from "./service";
import type { Identity } from "./transport";

const unreachable =
  "いまの状態ではできません: 相手の PC に届きません。アドレスと、相手の PC の接続コードがまだ有効かを確かめてください";
const mismatched = "いまの状態ではできません: 接続コードを作成した PC と違います。アドレスを確かめてください";
const refused = "いまの状態ではできません: 相手の PC に断られました。相手の PC で新しい接続コードを作成してください";
const off = "いまの状態ではできません: リモート接続がオフです";
const notApproved =
  "いまの状態ではできません: 相手の PC で許可されなかったか、通信が切れました。もう一度つなぐには、相手の PC で新しい接続コードを作成してください";
const gone = "いまの状態ではできません: この要求はもうありません";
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

// 1 台の鍵の置き場所。作り直すサービスに同じものを渡すと、開き直しになる。
const newStore = () => ({ repository: new MemoryRepository(), lock: new MemoryLock() });

function pc(
  host: string,
  name = `${host} の名前`,
  o: {
    unavailable?: string;
    store?: ReturnType<typeof newStore>;
    started?: boolean;
    operations?: readonly remote.Operation[];
  } = {},
) {
  const store = o.store ?? newStore();
  const transport = new FakeTransport(net, host);
  const events = new Recorder();
  // 出した OS の通知の id と、窓が前にあるか
  const notified: string[] = [];
  const window = { focused: false };
  const catalog = new FakeCatalog();
  const service = new Service({
    catalog,
    transport,
    publisher: events,
    now: clock.now,
    random: (bytes) => new Uint8Array(bytes).fill(++randoms),
    name,
    operations: o.operations ?? remote.operations,
    after: clock.after,
    focused: () => window.focused,
    notify: (id) => notified.push(id),
    unavailable: o.unavailable,
    repository: store.repository,
    lock: store.lock,
  });
  if (o.started !== false) service.start();
  secrets.push(name);
  return { host, name, store, address: remote.newAddress(host), transport, events, service, notified, window, catalog };
}

type PC = ReturnType<typeof pc>;

// コードも相手も要求も無い状態
const idle = {
  code: undefined,
  addresses: [],
  peers: [],
  request: undefined,
  waitingNumber: undefined,
  blocked: undefined,
  listenError: undefined,
  canRenewKey: false,
};

// 覚えた相手の全部と、そのうち接続中の相手
const names = (p: PC) => p.service.status().peers.map((peer) => peer.name);
const online = (p: PC) =>
  p.service
    .status()
    .peers.filter((peer) => peer.connected)
    .map((peer) => peer.name);

// アプリを終えて、同じ置き場所で開き直す。
async function reopen(p: PC, name = p.name, host = p.host): Promise<PC> {
  p.service.close();
  await p.service.settled();
  await settle();
  const next = pc(host, name, { store: p.store });
  await settle();
  return next;
}

async function issue(p: PC): Promise<remote.Code> {
  await p.service.issueCode();
  const text = p.service.status().code;
  if (text === undefined) throw new Error("コードが無い");
  const code = remote.parseCode(text);
  secrets.push(text, code.secret);
  return code;
}

// つなぎ始める。結果は done で待つ(先に失敗しても、拾い忘れにしない)。
async function start(from: PC, to: PC, code: remote.Code): Promise<{ done: Promise<void> }> {
  const done = from.service.connect(to.address, code);
  done.catch(() => {});
  await settle();
  return { done };
}

function requestOf(p: PC) {
  const request = p.service.status().request;
  if (request === undefined) throw new Error("許可を待つ要求が無い");
  return request;
}

// 出した側が許可するところまで通してつなぐ。許可を待つ前に終われば、その失敗を返す。
async function join(from: PC, to: PC, code: remote.Code): Promise<void> {
  const { done } = await start(from, to, code);
  const request = to.service.status().request;
  if (request !== undefined) await to.service.approve(request.id);
  await done;
}

async function connected(): Promise<{ a: PC; b: PC }> {
  const a = pc("a");
  const b = pc("b");
  await join(b, a, await issue(a));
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

// それぞれの端で、1 通の上限を広げた回数。[つなぎに行った端, 受けた端]
const widened = () => net.links.map((l) => [l.dialed.widened, l.accepted.widened]);

const lastLink = () => {
  const link = net.links.at(-1);
  if (link === undefined) throw new Error("接続が無い");
  return link;
};

// 手順を持たない、生の相手。テストが 1 行ずつ送る。
async function raw(to: PC, o: { anonymous?: boolean } = {}) {
  secrets.push(hello([]).name);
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
  secrets.push(code.secret, remote.formatCode(code), hello([]).name);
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
    await join(pc("b"), a, first);
    const c = pc("c");
    // 覚えた相手のために待ち受けは開いたままなので、届いたうえで断られる
    await fails(c.service.connect(a.address, first), refused);
    expect(lastLink().accepted.sent).toEqual([]);

    const second = await issue(a);
    await fails(c.service.connect(a.address, first), refused);
    expect(lastLink().accepted.sent).toEqual([]);

    const third = await issue(a);
    await fails(c.service.connect(a.address, second), refused);
    expect(lastLink().accepted.sent).toEqual([]);
    await join(c, a, third);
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
    const settled = Promise.allSettled(b_c.map((p) => p.service.connect(a.address, code)));
    await settle();
    await a.service.approve(requestOf(a).id);
    const results = await settled;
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
    await join(pc("b"), a, code);
    expect(names(a)).toEqual(["b の名前"]);
  });

  test("出した側は、番号が合わない相手に hello を返してから切る", async () => {
    const a = pc("a");
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send(hello([2]));
    expect(peer.received.map((line) => JSON.parse(line) as unknown)).toEqual([
      { type: "paired" },
      // 許可していないので、この PC の名前は渡さない
      { type: "hello", protocols: [1], name: "", operations: ["tasks", "timeline", "send"] },
    ]);
    expect(a.service.status().request).toBeUndefined();
    expect(peer.conn.isClosed).toBe(true);
    expect(peer.accepted.widened).toBe(0);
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

  // 本物の接続は、読み始める前に届いた行を、start の中で渡すことがある
  test("読み始めた時点で pair が届いていても、許可を待つ", async () => {
    const a = pc("a");
    const code = await issue(a);
    const transport = new FakeTransport(net, "raw");
    const listener = net.listeners.get("a");
    if (listener === undefined) throw new Error("待ち受けが無い");
    const onConn = listener.onConn;
    net.listeners.set("a", {
      ...listener,
      onConn: (conn) => {
        (conn as FakeConn).deliver(JSON.stringify({ type: "pair", version: 1, secret: code.secret }));
        onConn(conn);
      },
    });
    const conn = await transport.dial(transport.createIdentity(), a.address, new AbortController().signal);
    conn.start(() => {});
    conn.send(JSON.stringify(hello([1])));
    await settle();
    expect(a.service.status().request?.name).toBe("生の PC");
  });

  test("合言葉が合ったあとの失敗は、ログに残して切る", async () => {
    const a = pc("a");
    const code = await issue(a);
    const peer = await raw(a);
    a.events.publish = () => {
      throw new Error("知らせに失敗した");
    };
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    expect(peer.conn.isClosed).toBe(true);
    // log, info, debug, warn, error の順
    expect(logs.map((l) => l.mock.calls.length)).toEqual([0, 0, 0, 1, 0]);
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
    expect(lastLink().dialed.widened).toBe(0);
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

describe("鍵の置き場所が使えないとき", () => {
  const unavailable = "置き場所が分かりません";
  const refusal = new ConflictError(unavailable);

  test("オンでは、状態に理由を出し、コードの作成も接続も同じ理由で断り、錠にも鍵にも触らない", async () => {
    const a = pc("192.0.2.1", "a", { unavailable });
    const calls = [spyOn(a.transport, "createIdentity"), spyOn(a.transport, "listen"), spyOn(a.transport, "dial")];
    const code = remote.newCode(remote.newFingerprint("ab".repeat(32)), new Uint8Array(16));

    expect(a.service.status()).toEqual({ ...idle, blocked: unavailable });
    await expect(a.service.issueCode()).rejects.toThrow(refusal);
    await expect(a.service.connect(remote.newAddress("192.0.2.2"), code)).rejects.toThrow(refusal);
    for (const call of calls) expect(call).not.toHaveBeenCalled();
    expect([a.store.lock.attempts, a.store.repository.loads]).toEqual([0, 0]);
    expect(a.events.events()).toEqual([{ type: "RemoteChanged" }]);
  });

  test("オフにすると、ほかのオフと同じになる", async () => {
    const a = pc("192.0.2.1", "a", { unavailable });
    a.service.stop();
    expect(a.service.status()).toEqual(idle);
    await expect(a.service.issueCode()).rejects.toThrow(off);
  });
});

describe("待ち受け", () => {
  test("オンにしただけでは待ち受けず、鍵も作らない", () => {
    const a = pc("a");
    expect(net.listeners.size).toBe(0);
    expect(net.identities).toEqual([]);
    expect(a.service.status()).toEqual(idle);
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
    expect(a.service.status()).toEqual({ ...idle, canRenewKey: true });
  });

  test("期限のタイマーが遅れても、切れたコードは出さず、つなぎに来た相手を切って待ち受けをやめる", async () => {
    const a = pc("a");
    await issue(a);
    const published = a.events.events().length;
    clock.jump(remote.codeLifetimeMs - 1);
    expect(a.service.status().code).toBeDefined();
    clock.jump(1);
    expect(a.service.status()).toEqual({ ...idle, canRenewKey: true });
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

  test("コードが使われても覚えた相手のために待ち受け、入れた側は待ち受けない", async () => {
    const { a } = await connected();
    expect([...net.listeners.keys()]).toEqual(["a"]);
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

  test("paired が 10 秒来なければ接続を閉じ、断られたと伝える", async () => {
    const host = await rawHost(() => undefined);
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

  test("45 秒何も来ないと切れて切断中になり、1 秒後につなぎ直す", async () => {
    const host = await rawHost(answer);
    const b = pc("b");
    await b.service.connect(host.address, host.code);
    await clock.advance(15_000);
    expect(lastLink().dialed.sent.at(-1)).toBe('{"type":"ping"}');
    lastLink().accepted.send('{"type":"ping"}');
    await clock.advance(44_999);
    expect(online(b)).toEqual(["生の PC"]);
    await clock.advance(1);
    expect([names(b), online(b)]).toEqual([["生の PC"], []]);
    expect(net.open).toBe(0);
    await clock.advance(1000);
    expect(online(b)).toEqual(["生の PC"]);
    expect(b.transport.dials).toBe(2);
  });

  test("相手が切ると、一覧に残って切断中になる", async () => {
    const { a, b } = await connected();
    b.service.stop();
    await settle();
    expect([names(a), online(a)]).toEqual([["b の名前"], []]);
    expect(clock.pending).toBe(0);
  });

  test("置き換えた相手も、覚えた順に並ぶ", async () => {
    const { a, b } = await connected();
    await join(pc("c"), a, await issue(a));
    await join(b, a, await issue(a));
    await settle();
    expect(names(a)).toEqual(["b の名前", "c の名前"]);
  });

  test("同じ相手がつなぎ直すと行は 1 つのままで、古い接続が切れても消えない", async () => {
    const { a, b } = await connected();
    const old = lastLink();
    await join(b, a, await issue(a));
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
    expect(p.service.status()).toEqual(idle);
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

  test("listen の途中で止めたら、開いた待ち受けが閉じるまで settled は終わらない", async () => {
    const a = pc("a");
    const gate = new Gate();
    a.transport.listenGate = gate;
    const failed = fails(a.service.issueCode(), off);
    await settle();
    a.service.stop();
    let open: number | undefined;
    const settled = a.service.settled().then(() => {
      open = net.listeners.size;
    });
    await settle();
    expect(open).toBeUndefined();
    gate.open();
    await settled;
    expect(open).toBe(0);
    await failed;
  });

  test("待っている listen が失敗しても、settled は reject しない", async () => {
    const a = pc("a");
    const gate = new Gate();
    a.transport.listenGate = gate;
    a.transport.busy = true;
    const failed = fails(a.service.issueCode(), off);
    await settle();
    a.service.stop();
    const settled = a.service.settled();
    gate.open();
    await expect(settled).resolves.toBeUndefined();
    await failed;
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
    // 鍵の用意を待ってから dial するので、始まるのを待つ
    await settle();
    expect(b.transport.dials).toBe(1);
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
      expect(b.service.status()).toEqual(idle);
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

  test("接続中でも、待ち受け中でも、すぐに全部捨て、次も同じ鍵になる", async () => {
    const { a, b } = await connected();
    const before = await issue(a);
    a.service.stop();
    expect(a.service.status()).toEqual(idle);
    expect(net.listeners.size).toBe(0);
    await settle();
    nothingLeft(a);
    // 入れた側のつなぎ直しも止める
    b.service.stop();
    expect(clock.pending).toBe(0);
    a.service.start();
    expect((await issue(a)).fingerprint).toBe(before.fingerprint);
  });
});

describe("許可", () => {
  const sentBy = (lines: readonly string[]) => lines.map((line) => (JSON.parse(line) as { type: string }).type);

  // b が a のコードを入れて、許可を待っている状態
  async function waiting() {
    const a = pc("a");
    const b = pc("b");
    const code = await issue(a);
    const { done } = await start(b, a, code);
    const link = lastLink();
    return { a, b, code, done, link };
  }

  test("許可するまで、出した側の名前は渡らず、どちらの一覧にも出ない", async () => {
    const { a, b, done, link } = await waiting();
    const number = remote.confirmationNumber(b.transport.fingerprint(net.identities[1]));
    const { id, ...asked } = requestOf(a);
    expect(typeof id).toBe("string");
    expect(asked).toEqual({ name: "b の名前", number });
    expect(number).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){4}$/);
    expect(b.service.status().waitingNumber).toBe(number);
    expect(a.service.status().waitingNumber).toBeUndefined();
    expect(b.service.status().request).toBeUndefined();
    await clock.advance(30_000);
    expect([names(a), names(b)]).toEqual([[], []]);
    expect(link.accepted.sent.join("")).not.toContain("a の名前");
    // 待つ間は、両側が ping を送る
    expect(sentBy(link.accepted.sent)).toEqual(["paired", "ping", "ping"]);
    expect(sentBy(link.dialed.sent)).toEqual(["pair", "hello", "ping", "ping"]);

    expect(widened()).toEqual([[0, 0]]);

    await a.service.approve(requestOf(a).id);
    await done;
    expect(widened()).toEqual([[1, 1]]);
    expect([names(a), names(b)]).toEqual([["b の名前"], ["a の名前"]]);
    expect(a.service.status().request).toBeUndefined();
    expect(b.service.status().waitingNumber).toBeUndefined();
    expect(a.service.status().peers[0]?.number).toBe(number);
    expect(b.service.status().peers[0]?.number).toBe(
      remote.confirmationNumber(a.transport.fingerprint(net.identities[0])),
    );
  });

  // hello のすぐ後ろに届く大きい行を読めるように、hello を扱う同じ区間で広げる
  test("出した側は許可した区間で、入れた側は hello を受けた区間で、上限を広げる", async () => {
    const { a, done, link } = await waiting();
    link.dialed.hold();
    const approved = a.service.approve(requestOf(a).id);
    // 保存できるまでは、hello を返さないので広げない
    expect(link.accepted.widened).toBe(0);
    await approved;
    expect(link.accepted.widened).toBe(1);
    await settle();
    expect(link.dialed.widened).toBe(0);
    link.dialed.release();
    expect(link.dialed.widened).toBe(1);
    await done;
  });

  // 許可の前の上限は 1 KiB。長さは文字数でなくバイト数で数える
  test("255 文字の日本語の PC 名でも、入れた側の hello は 1 KiB に収まり、つながる", async () => {
    const a = pc("a");
    const b = pc("b", "あ".repeat(255));
    await join(b, a, await issue(a));
    const helloLine = lastLink().dialed.sent.find((line) => line.includes('"hello"'));
    expect(helloLine).toBeDefined();
    expect(Buffer.byteLength(helloLine!)).toBeLessThanOrEqual(1024);
    expect(names(a)).toEqual(["あ".repeat(64)]);
  });

  type Waiting = Awaited<ReturnType<typeof waiting>>;

  // timers は、残るタイマーの数。作り直すと、新しいコードの期限の 1 つが残る
  test.each<[string, (w: Waiting) => unknown, string, number]>([
    ["断る", ({ a }) => a.service.reject(requestOf(a).id), notApproved, 0],
    ["90 秒たつ", () => clock.advance(90_000), notApproved, 0],
    ["相手が切る", ({ b }) => b.service.stop(), off, 0],
    ["この PC をオフにする", ({ a }) => a.service.stop(), notApproved, 0],
    ["コードを作り直す", ({ a }) => a.service.issueCode(), notApproved, 1],
  ])("%s と要求が消え、使ったコードは通らない", async (_, act, message, timers) => {
    const w = await waiting();
    const failed = fails(w.done, message);
    const { id } = requestOf(w.a);
    await act(w);
    await failed;
    await settle();
    expect(w.a.service.status().request).toBeUndefined();
    expect(w.b.service.status().waitingNumber).toBeUndefined();
    expect([names(w.a), names(w.b)]).toEqual([[], []]);
    expect([w.link.dialed.widened, w.link.accepted.widened]).toEqual([0, 0]);
    expect(net.open).toBe(0);
    expect(clock.pending).toBe(timers);
    await expect(w.a.service.approve(id)).rejects.toThrow(gone);
    const again = await pc("c")
      .service.connect(w.a.address, w.code)
      .then(
        () => "ok",
        () => "failed",
      );
    expect(again).toBe("failed");
    expect(w.a.service.status().request).toBeUndefined();
  });

  test("89 秒では許可でき、90 秒では許可できない", async () => {
    const early = await waiting();
    await clock.advance(89_000);
    await early.a.service.approve(requestOf(early.a).id);
    await early.done;
    expect(names(early.a)).toEqual(["b の名前"]);
    early.a.service.stop();

    net = new FakeNetwork();
    const late = await waiting();
    const failed = fails(late.done, notApproved);
    const { id } = requestOf(late.a);
    await clock.advance(90_000);
    await failed;
    await expect(late.a.service.approve(id)).rejects.toThrow(gone);
    expect(names(late.a)).toEqual([]);
  });

  test.each(["approve", "reject"] as const)(
    "90 秒のタイマーが遅れていても、過ぎた要求は出さず %s できない",
    async (method) => {
      const { a, done } = await waiting();
      const failed = fails(done, notApproved);
      const { id } = requestOf(a);
      clock.jump(89_999);
      expect(a.service.status().request?.id).toBe(id);
      clock.jump(1);
      expect(a.service.status().request).toBeUndefined();
      await expect((async () => a.service[method](id))()).rejects.toThrow(gone);
      await failed;
      expect(names(a)).toEqual([]);
    },
  );

  test("要求の id は要求ごとに違い、前の要求の id では許可できない", async () => {
    const { a, b, done } = await waiting();
    const failed = fails(done, notApproved);
    const first = requestOf(a).id;
    const { done: second } = await start(b, a, await issue(a));
    await failed;
    expect(requestOf(a).id).not.toBe(first);
    await expect(a.service.approve(first)).rejects.toThrow(gone);
    expect(() => a.service.reject(first)).toThrow(gone);
    expect(names(a)).toEqual([]);
    await a.service.approve(requestOf(a).id);
    await second;
  });

  test("コードを作り直すと、合言葉は合ったがまだ hello が来ていない接続も閉じる", async () => {
    const a = pc("a");
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await a.service.issueCode();
    await settle();
    expect(peer.conn.isClosed).toBe(true);
    expect(net.open).toBe(0);
  });

  test("出した側は、何も届かなければ 45 秒で要求を消して切る", async () => {
    const a = pc("a");
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send(hello([1]));
    await clock.advance(44_999);
    expect(a.service.status().request).toBeDefined();
    await clock.advance(1);
    expect(a.service.status().request).toBeUndefined();
    expect(net.open).toBe(0);
    expect(clock.pending).toBe(0);
  });

  const pairedOnly = (type: string) => (type === "pair" ? { type: "paired" } : undefined);

  test("入れた側は、出した側が hello を返さなければ 100 秒で終わる", async () => {
    const host = await rawHost(pairedOnly);
    const b = pc("b");
    const failed = fails(b.service.connect(host.address, host.code), notApproved);
    await settle();
    // 出した側は ping だけを送り続ける
    for (let i = 0; i < 6; i++) {
      await clock.advance(15_000);
      lastLink().accepted.send('{"type":"ping"}');
    }
    await clock.advance(9_999);
    expect(net.open).toBe(2);
    await clock.advance(1);
    await failed;
    expect(net.open).toBe(0);
    expect(clock.pending).toBe(0);
    expect(b.service.status()).toEqual({ ...idle, canRenewKey: true });
  });

  test("入れた側は、paired のあと何も届かなければ 45 秒で切る", async () => {
    const host = await rawHost(pairedOnly);
    const b = pc("b");
    const failed = fails(b.service.connect(host.address, host.code), notApproved);
    await clock.advance(44_999);
    expect(net.open).toBe(2);
    await clock.advance(1);
    await failed;
    expect(net.open).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("paired のあとに相手が閉じたら、許可されなかったと伝える", async () => {
    const host = await rawHost((type, conn) => (type === "pair" ? { type: "paired" } : conn.close()));
    await fails(pc("b").service.connect(host.address, host.code), notApproved);
  });

  // v2026.12.30.002 の入れた側は、paired のあと hello を送り、10 秒で返事が無ければ切る。
  // 逆向き(その版が出した側)は、hello をすぐ返す rawHost のテストで確かめている。
  test("前の版の入れた側は、許可の前に自分から切り、要求が消える", async () => {
    const a = pc("a");
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send(hello([1]));
    await clock.advance(10_000);
    expect(sentBy(peer.received)).toEqual(["paired"]);
    peer.conn.close();
    await settle();
    expect(a.service.status().request).toBeUndefined();
    expect(clock.pending).toBe(0);
  });

  test("前の版の出した側とは、許可なしでつながる", async () => {
    const host = await rawHost(answer);
    const b = pc("b");
    await b.service.connect(host.address, host.code);
    expect(names(b)).toEqual(["生の PC"]);
    expect(b.service.status().waitingNumber).toBeUndefined();
  });
});

describe("OS の通知", () => {
  // b が a のコードを入れて、許可を待つところまで進める
  async function ask(b: PC, a: PC) {
    return start(b, a, await issue(a));
  }

  test("窓が前に無いときに要求が来たら、要求の id で 1 回だけ知らせる", async () => {
    const a = pc("a");
    const b = pc("b");
    const { done } = await ask(b, a);
    const { id } = requestOf(a);
    await clock.advance(60_000);
    expect(a.notified).toEqual([id]);
    await a.service.approve(id);
    await done;
    expect(a.notified).toEqual([id]);
    // 入れた側は知らせない
    expect(b.notified).toEqual([]);
  });

  test("知らせる時点で、要求は状態に出ていて RemoteChanged も出ている", async () => {
    const a = pc("a");
    const seen: unknown[] = [];
    a.notified.push = () => {
      seen.push([a.service.status().request?.name, a.events.events().length]);
      return 0;
    };
    await ask(pc("b"), a);
    // コードを作った、使った、要求が来た
    expect(seen).toEqual([["b の名前", 3]]);
  });

  test("窓が前にあれば知らせず、そのあと後ろに回っても知らせない", async () => {
    const a = pc("a");
    a.window.focused = true;
    await ask(pc("b"), a);
    a.window.focused = false;
    await clock.advance(30_000);
    expect(a.notified).toEqual([]);
  });

  test("要求ごとに、違う id で知らせる", async () => {
    const a = pc("a");
    const b = pc("b");
    await ask(b, a);
    await ask(b, a);
    expect(a.notified).toHaveLength(2);
    expect(new Set(a.notified).size).toBe(2);
  });

  test("番号が合わない相手は、知らせない", async () => {
    const a = pc("a");
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send(hello([2]));
    expect(a.notified).toEqual([]);
  });

  test("通知に失敗しても、要求と接続は残り、許可できる", async () => {
    const a = pc("a");
    a.notified.push = () => {
      throw new Error("通知を出せません");
    };
    const { done } = await ask(pc("b"), a);
    await a.service.approve(requestOf(a).id);
    await done;
    expect(names(a)).toEqual(["b の名前"]);
    // log, info, debug, warn, error の順
    expect(logs.map((l) => l.mock.calls.length)).toEqual([0, 0, 0, 1, 0]);
  });
});

describe("2 台が互いのコードを入れる", () => {
  // small が指紋の小さいほう(鍵を先に作る)
  async function both() {
    const small = pc("a");
    const large = pc("b");
    const smallCode = await issue(small);
    const largeCode = await issue(large);
    // 鍵の番号が指紋になる
    expect(small.transport.fingerprint(net.identities[0]) < large.transport.fingerprint(net.identities[1])).toBe(true);
    const { done: toSmall } = await start(large, small, smallCode);
    const { done: toLarge } = await start(small, large, largeCode);
    return { small, large, done: [toSmall, toLarge] };
  }

  // 両側が開いたままの接続
  function alive() {
    return net.links.filter((l) => !l.accepted.isClosed && !l.dialed.isClosed);
  }

  async function oneEach(small: PC, large: PC, done: Promise<void>[]) {
    await Promise.all(done);
    await settle();
    expect([names(small), names(large)]).toEqual([["b の名前"], ["a の名前"]]);
    expect([small.service.status().request, large.service.status().request]).toEqual([undefined, undefined]);
    expect([small.service.status().waitingNumber, large.service.status().waitingNumber]).toEqual([
      undefined,
      undefined,
    ]);
    expect(net.open).toBe(2);
    expect(alive()).toHaveLength(1);
    // 残った接続を出した側と入れた側は、その役を覚えている(net.links の 0 本目は small がコードを出した接続)
    const [host, joiner] = alive()[0] === net.links[0] ? [small, large] : [large, small];
    expect(roles(host)[0]).toContain("出した");
    expect(roles(joiner)[0]).toContain("入れた");
  }

  test.each(["small", "large"] as const)(
    "返事が届く前に両方が許可すると(%s が先)、指紋の小さいほうが出した接続が残る",
    async (first) => {
      const { small, large, done } = await both();
      const order = first === "small" ? [small, large] : [large, small];
      const ids = order.map((p) => requestOf(p).id);
      await Promise.all(order.map((p, i) => p.service.approve(ids[i])));
      await oneEach(small, large, done);
      // net.links の 0 本目が、small の出した接続
      expect(alive()).toEqual([net.links[0]]);
    },
  );

  test.each(["small", "large"] as const)(
    "%s の許可が先に届くと、もう片方の要求は消え、許可した接続が残る",
    async (first) => {
      const { small, large, done } = await both();
      const [one, other] = first === "small" ? [small, large] : [large, small];
      const { id } = requestOf(other);
      await one.service.approve(requestOf(one).id);
      await settle();
      await expect(other.service.approve(id)).rejects.toThrow(gone);
      await oneEach(small, large, done);
      expect(alive()).toEqual([net.links[first === "small" ? 0 : 1]]);
    },
  );

  test("残らない接続が切れた知らせが、残る接続の hello より先に届いても、残る接続がつながる", async () => {
    const { small, large, done } = await both();
    // net.links の 0 本目が small の出した接続で、dialed が large の端
    const kept = net.links[0];
    if (kept === undefined) throw new Error("接続が無い");
    kept.dialed.hold();
    const ids = [requestOf(small).id, requestOf(large).id];
    await Promise.all([small.service.approve(ids[0]), large.service.approve(ids[1])]);
    await settle();
    // large は、自分が出した接続が切れて、いったん切断中になる
    expect(online(large)).toEqual([]);
    kept.dialed.release();
    await oneEach(small, large, done);
    expect(alive()).toEqual([kept]);
  });

  test("つながっているときに、指紋の大きいほうが出した接続を許可しても、前の接続が残る", async () => {
    const { a, b } = await connected();
    const before = alive();
    await join(a, b, await issue(b));
    await settle();
    expect(alive()).toEqual(before);
    expect([names(a), names(b)]).toEqual([["b の名前"], ["a の名前"]]);
    expect(net.open).toBe(2);
  });
});

test("コード、要求、相手、オフで変わるたびに RemoteChanged を発行する", async () => {
  const a = pc("a");
  const b = pc("b");
  const count = (p: PC) => p.events.events().filter((e) => e.type === "RemoteChanged").length;
  const code = await issue(a);
  expect(count(a)).toBe(1);
  const { done } = await start(b, a, code);
  // コードを使った、要求が来た
  expect(count(a)).toBe(3);
  // 鍵ができた、許可を待ち始めた
  expect(count(b)).toBe(2);
  await a.service.approve(requestOf(a).id);
  await done;
  // 相手が増えた
  expect(count(a)).toBe(4);
  expect(count(b)).toBe(3);
  b.service.stop();
  await settle();
  expect(count(a)).toBe(5);
  expect(count(b)).toBe(4);

  // 要求が消えたことと、待つのが終わったことも知らせる。覚えた相手には許可を聞かないので、別の PC から
  const c = pc("c");
  const second = await start(c, a, await issue(a));
  const failed = fails(second.done, notApproved);
  const before = [count(a), count(c)];
  a.service.reject(requestOf(a).id);
  await failed;
  expect([count(a), count(c)]).toEqual([before[0] + 1, before[1] + 1]);
});

const blockedByOther =
  "この PC で、別の tsumugi がリモート接続を使っています。そちらを終えると、1 分ほどで使えるようになります";
const unreadable = "この PC の鍵か、覚えた相手の記録を読めないので、リモート接続を使えません。ほかの機能は使えます";
const keyNotSaved =
  "いまの状態ではできません: この PC の鍵を保存できなかったので、つなげません。もう一度試してください";
const approveNotSaved = "相手を保存できなかったので、まだつながっていません。もう一度「許可」を押してください";
const disconnectNotSaved = "相手を保存できなかったので、切断しました。新しい接続コードでやり直してください";
const moved =
  "覚えているアドレスで、別の PC が応答しました。相手のアドレスが変わったときは「アドレスを変更」で直してください。相手が鍵を再作成したときは、取り消してから新しい接続コードでつないでください";
const maybeRevoked = "相手の PC で取り消された可能性があります。つなぐ必要が無ければ、この PC でも取り消してください";
const outdatedPeer = "相手の PC の tsumugi を更新してください";
const busyPort = "いまの状態ではできません: ポート 28460 で待ち受けられません";

const rejectedHere = "いまの状態ではできません: この相手の許可を断ったので、つなぎません";

// 保存した相手ごとの役。「出した」はこの PC がコードを出して許した、「入れた」はコードを入れた
const roles = (p: PC) =>
  [...p.store.repository.peers.values()].map((peer) =>
    [peer.issued ? "出した" : "", peer.address === undefined ? "" : "入れた"].filter((r) => r !== "").join("と"),
  );
const problems = (p: PC) => p.service.status().peers.map((peer) => peer.problem);
const fingerprintOf = (p: PC) => {
  const identity = p.store.repository.identity;
  if (identity === undefined) throw new Error("鍵が無い");
  return p.transport.fingerprint(identity);
};

const notRemoved = "切断しましたが、取り消しを保存できませんでした。もう一度「取り消す」を押してください";
const notRemovedError = `いまの状態ではできません: ${notRemoved}`;

const revoke = (p: PC, other: PC) => p.service.revoke(fingerprintOf(other));
const records = (p: PC) => p.store.repository.peers.size;
const states = (p: PC) => p.service.status().peers.map((peer) => [peer.name, peer.connected, peer.problem]);

// 鍵を持つ相手になりすます生の待ち受け。届いた行を覚える。
async function serve(identity: Identity, host: string, reply: (type: string, conn: FakeConn) => unknown) {
  const transport = new FakeTransport(net, host);
  const received: string[] = [];
  const listener = await transport.listen(identity, (c) => {
    const conn = c as FakeConn;
    conn.start((line) => {
      received.push(line);
      const answered = reply((JSON.parse(line) as { type: string }).type, conn);
      if (answered !== undefined) conn.send(JSON.stringify(answered));
    });
  });
  return { received, listener };
}

describe("覚えて、つなぎ直す", () => {
  async function returned(a: PC, b: PC) {
    await clock.advance(60_000);
    expect([online(a), online(b)]).toEqual([["b の名前"], ["a の名前"]]);
    expect([a.service.status().request, b.service.status().waitingNumber]).toEqual([undefined, undefined]);
  }

  test.each(["出した側", "入れた側"] as const)("%sを開き直すと、コードも許可もなしで戻り、鍵は同じ", async (which) => {
    let { a, b } = await connected();
    const identities = [a.store.repository.identity, b.store.repository.identity];
    const notified = a.notified.length;
    if (which === "出した側") {
      a = await reopen(a);
      expect([names(b), online(b)]).toEqual([["a の名前"], []]);
    } else {
      b = await reopen(b);
      // 入れた側は、読み込めたらすぐつなぎに行く(時間を進めなくても戻る)
      expect(online(a)).toEqual(["b の名前"]);
    }
    await returned(a, b);
    expect([a.store.repository.identity, b.store.repository.identity]).toEqual(identities);
    expect(net.identities).toHaveLength(2);
    expect(a.notified.length).toBe(which === "出した側" ? 0 : notified);
  });

  test.each(["出した側", "入れた側"] as const)("%sをオフにしてオンにすると、戻る", async (which) => {
    const { a, b } = await connected();
    const target = which === "出した側" ? a : b;
    target.service.stop();
    expect(target.service.status()).toEqual(idle);
    await settle();
    target.service.start();
    await returned(a, b);
    expect(net.identities).toHaveLength(2);
    expect(net.open).toBe(2);
  });

  test("つなぎ直す間隔は 1 秒から倍になって 60 秒で止まり、つながると 1 秒に戻る", async () => {
    const { a, b } = await connected();
    async function dialsAt(seconds: readonly number[]) {
      for (const s of seconds) {
        const before = b.transport.dials;
        await clock.advance(s * 1000 - 1);
        expect(b.transport.dials).toBe(before);
        await clock.advance(1);
        expect(b.transport.dials).toBe(before + 1);
      }
    }
    a.service.stop();
    await settle();
    await dialsAt([1, 2, 4, 8, 16, 32, 60, 60]);
    a.service.start();
    await dialsAt([60]);
    expect(online(b)).toEqual(["a の名前"]);
    a.service.stop();
    await settle();
    await dialsAt([1]);
    // 届かないだけなら、行に文は出さず、ログも残さない
    expect(problems(b)).toEqual([undefined]);
    expect(logs.map((l) => l.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
  });

  test("知らない相手の hello には、1 行も返さない", async () => {
    const { a } = await connected();
    const peer = await raw(a);
    await peer.send(hello([1]));
    expect(peer.accepted.sent).toEqual([]);
    expect(peer.accepted.isClosed).toBe(true);
    expect(names(a)).toEqual(["b の名前"]);
  });

  test("この PC がコードを入れた相手の hello には、1 行も返さない", async () => {
    const { a, b } = await connected();
    await issue(b);
    const identity = a.store.repository.identity!;
    const conn = await new FakeTransport(net, "raw").dial(identity, b.address, new AbortController().signal);
    conn.start(() => {});
    conn.send(JSON.stringify(hello([1])));
    await settle();
    expect(lastLink().accepted.sent).toEqual([]);
    expect(lastLink().accepted.isClosed).toBe(true);
  });

  test("覚えたアドレスで指紋の違う相手が応答したら、1 行も送らずに文を出し、届かなくなれば消す", async () => {
    const { a, b } = await connected();
    a.service.stop();
    const impostor = new FakeTransport(net, "a");
    const listener = await impostor.listen(impostor.createIdentity(), () => {});
    await clock.advance(1000);
    expect(lastLink().dialed.sent).toEqual([]);
    expect(lastLink().dialed.isClosed).toBe(true);
    expect(problems(b)).toEqual([moved]);
    listener.close();
    await clock.advance(2000);
    expect(problems(b)).toEqual([undefined]);
  });

  // どちらも、前からの接続か、相手から来た接続で「接続中」のまま
  test("つながっている相手の行には、別の道での失敗の文を出さない", async () => {
    const { a, b } = await connected();
    a.store.repository.failPeer = true;
    await b.service.connect(a.address, await issue(a));
    expect([online(a), problems(a)]).toEqual([[b.name], [undefined]]);

    a.store.repository.failPeer = false;
    await join(a, b, await issue(b));
    a.service.close();
    await a.service.settled();
    await settle();
    // b がつなぎに行くアドレスには別の PC がいて、a は別のアドレスから b につなぐ
    await issue(pc("a", "別の PC"));
    const gate = new Gate();
    b.transport.dialGate = gate;
    await clock.advance(1000);
    pc("a2", a.name, { store: a.store });
    await settle();
    gate.open();
    await settle();
    expect([online(b), problems(b)]).toEqual([[a.name], [undefined]]);
  });

  test.each<[string, (type: string, conn: FakeConn) => unknown, string | undefined]>([
    ["hello の前に切る", (_, conn) => conn.close(), maybeRevoked],
    ["番号の合わない hello を返す", () => hello([2]), "この PC の tsumugi を更新してください"],
    ["番号の無い hello を返す", () => hello([]), outdatedPeer],
    ["何も返さない", () => undefined, undefined],
  ])("覚えた相手が%sと、行の文は決まったものになる", async (_, reply, problem) => {
    const { a, b } = await connected();
    const identity = a.store.repository.identity!;
    a.service.stop();
    await serve(identity, "a", reply);
    await clock.advance(1000);
    await clock.advance(10_000);
    expect(problems(b)).toEqual([problem]);
    expect(online(b)).toEqual([]);
  });

  test("つながると、行の文は消える", async () => {
    const { a, b } = await connected();
    const identity = a.store.repository.identity!;
    a.service.stop();
    const { listener } = await serve(identity, "a", (_, conn) => conn.close());
    await clock.advance(1000);
    expect(problems(b)).toEqual([maybeRevoked]);
    listener.close();
    a.service.start();
    await clock.advance(60_000);
    expect(online(b)).toEqual(["a の名前"]);
    expect(problems(b)).toEqual([undefined]);
  });
});

describe("オフと終了のあとに残さない", () => {
  function expectNothing(...pcs: PC[]) {
    for (const p of pcs) {
      expect(p.service.status()).toEqual(idle);
      expect(p.store.lock.held).toBe(false);
    }
    expect([net.open, net.listeners.size, clock.pending]).toEqual([0, 0, 0]);
  }

  async function stopped(...pcs: PC[]) {
    for (const p of pcs) p.service.stop();
    await Promise.all(pcs.map((p) => p.service.settled()));
    await settle();
  }

  test("接続中と、つなぎ直しを待つ間", async () => {
    const { a, b } = await connected();
    await stopped(a, b);
    expectNothing(a, b);

    a.service.start();
    b.service.start();
    await clock.advance(60_000);
    expect(online(b)).toEqual(["a の名前"]);
    await stopped(a);
    expect(clock.pending).toBe(1);
    await stopped(b);
    expectNothing(a, b);
  });

  test("つなぎ直しの dial の途中", async () => {
    const { a, b: first } = await connected();
    let b = first;
    b.service.close();
    b = pc("b", "b の名前", { store: b.store, started: false });
    b.transport.dialGate = new Gate();
    b.service.start();
    await settle();
    expect(b.transport.dials).toBe(1);
    await stopped(a, b);
    expectNothing(a, b);
  });

  test("読み込みの途中", async () => {
    const { a, b } = await connected();
    await stopped(a, b);
    a.store.repository.loadGate = new Gate();
    a.service.start();
    await settle();
    a.service.stop();
    a.store.repository.loadGate.open();
    await a.service.settled();
    await settle();
    expectNothing(a);
  });

  test("錠を取る途中と、取れずに試し直しを待つ間", async () => {
    const { a, b } = await connected();
    await stopped(a, b);
    a.store.lock.gate = new Gate();
    const loads = a.store.repository.loads;
    a.service.start();
    await settle();
    a.service.stop();
    a.store.lock.gate.open();
    await a.service.settled();
    expect(a.store.repository.loads).toBe(loads);
    expectNothing(a);

    a.store.lock.gate = undefined;
    a.store.lock.busy = true;
    a.service.start();
    await settle();
    expect(clock.pending).toBe(1);
    await stopped(a);
    expectNothing(a);
  });

  test("待ち受けの試し直しを待つ間", async () => {
    const { a, b } = await connected();
    await stopped(b);
    a.service.stop();
    a.transport.busy = true;
    a.service.start();
    await settle();
    expect(clock.pending).toBe(1);
    await stopped(a);
    expectNothing(a, b);
  });

  test("保存の途中なら、settled は保存と錠の解放まで終わらない", async () => {
    const a = pc("a");
    const b = pc("b");
    const code = await issue(a);
    const { done } = await start(b, a, code);
    const failed = fails(done, off);
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    await a.service.approve(requestOf(a).id);
    await settle();
    b.service.stop();
    let finished = false;
    const settled = b.service.settled().then(() => {
      finished = true;
    });
    await settle();
    expect([finished, b.store.lock.held]).toEqual([false, true]);
    gate.open();
    await settled;
    await failed;
    expect(b.store.lock.held).toBe(false);
    // 許可されているので、記録は残る
    expect(roles(b)).toEqual(["入れた"]);
    await stopped(a);
    expectNothing(a, b);
  });

  test("終了のあとの start では、動き出さない", async () => {
    const a = pc("a");
    await settle();
    a.service.close();
    await a.service.settled();
    const attempts = a.store.lock.attempts;
    a.service.start();
    await settle();
    expect(a.service.isOn()).toBe(false);
    expect(a.store.lock.attempts).toBe(attempts);
  });

  test("オンにしていなければ、錠にも鍵にも触らない", async () => {
    const a = pc("a", "a", { started: false });
    a.service.stop();
    await a.service.settled();
    expect([a.store.lock.attempts, a.store.repository.loads]).toEqual([0, 0]);
    expect(a.events.events()).toEqual([]);
  });

  test("オフにしてすぐオンにすると、前の錠を外したあとに取り直す", async () => {
    const { a, b } = await connected();
    a.service.stop();
    a.service.start();
    await settle();
    expect(a.store.lock.held).toBe(true);
    expect(names(a)).toEqual(["b の名前"]);
    await clock.advance(1000);
    expect(online(b)).toEqual(["a の名前"]);
  });
});

describe("錠と読み込み", () => {
  test("錠を取れない間は何も始めず、間隔をあけて試し直し、取れたら始める", async () => {
    const { a, b } = await connected();
    await stopped(a, b);
    a.store.lock.busy = true;
    const loads = a.store.repository.loads;
    a.service.start();
    await settle();
    expect(a.service.status()).toEqual({ ...idle, blocked: blockedByOther });
    await expect(a.service.issueCode()).rejects.toThrow(blockedByOther);
    const code = remote.newCode(remote.newFingerprint("ab".repeat(32)), new Uint8Array(16));
    await expect(a.service.connect(b.address, code)).rejects.toThrow(blockedByOther);
    const attempts = a.store.lock.attempts;
    await clock.advance(1000 + 2000);
    expect(a.store.lock.attempts).toBe(attempts + 2);
    expect(a.store.repository.loads).toBe(loads);
    expect([net.listeners.size, net.open]).toEqual([0, 0]);

    a.store.lock.busy = false;
    await clock.advance(60_000);
    expect(a.service.status().blocked).toBeUndefined();
    expect(names(a)).toEqual(["b の名前"]);
    expect([...net.listeners.keys()]).toEqual(["a"]);
  });

  async function stopped(...pcs: PC[]) {
    for (const p of pcs) p.service.stop();
    await Promise.all(pcs.map((p) => p.service.settled()));
    await settle();
  }

  test.each<[string, (p: PC) => void, (p: PC) => void]>([
    [
      "読み込みが投げる",
      (p) => {
        p.store.repository.failLoad = true;
      },
      (p) => {
        p.store.repository.failLoad = false;
      },
    ],
    [
      "錠が投げる",
      (p) => {
        p.store.lock.fail = true;
      },
      (p) => {
        p.store.lock.fail = false;
      },
    ],
  ])("%sと、錠を外して試し直さず、オフにしてオンにすると読み直す", async (_, broken, fixed) => {
    const a = pc("a", "a", { started: false });
    broken(a);
    a.service.start();
    await settle();
    expect(a.service.status()).toEqual({ ...idle, blocked: unreadable, canRenewKey: true });
    await expect(a.service.issueCode()).rejects.toThrow(unreadable);
    expect(a.store.lock.held).toBe(false);
    const attempts = a.store.lock.attempts;
    await clock.advance(10 * 60_000);
    expect(a.store.lock.attempts).toBe(attempts);
    expect(clock.pending).toBe(0);

    fixed(a);
    a.service.stop();
    a.service.start();
    await settle();
    expect(a.service.status()).toEqual(idle);
    expect(a.store.lock.held).toBe(true);
  });

  test("読み込みの途中のコードの作成は、終わるのを待つ", async () => {
    const a = pc("a", "a", { started: false });
    const gate = new Gate();
    a.store.repository.loadGate = gate;
    a.service.start();
    const issued = a.service.issueCode();
    await settle();
    expect(net.listeners.size).toBe(0);
    gate.open();
    await issued;
    expect(a.service.status().code).toBeDefined();
  });
});

describe("鍵と相手の保存の失敗", () => {
  test("鍵を保存できなければ、コードも接続もせず、もう一度で作り直して使う", async () => {
    const a = pc("a");
    const code = await issue(pc("c"));
    a.store.repository.failIdentity = true;
    await expect(a.service.issueCode()).rejects.toThrow(keyNotSaved);
    await expect(a.service.connect(remote.newAddress("c"), code)).rejects.toThrow(keyNotSaved);
    expect([a.transport.dials, a.service.status().code]).toEqual([0, undefined]);
    expect([...net.listeners.keys()]).toEqual(["c"]);
    a.store.repository.failIdentity = false;
    await issue(a);
    expect(a.store.repository.identitySaves).toBe(1);
  });

  test("許可のときに保存できなければ、つながず、もう一度「許可」でつながる", async () => {
    const a = pc("a");
    const b = pc("b");
    const { done } = await start(b, a, await issue(a));
    const { id } = requestOf(a);
    a.store.repository.failPeer = true;
    await fails(a.service.approve(id), `いまの状態ではできません: ${approveNotSaved}`);
    expect([names(a), names(b)]).toEqual([[], []]);
    expect(requestOf(a).id).toBe(id);
    expect(b.service.status().waitingNumber).toBeDefined();
    expect(lastLink().accepted.sent.join("")).not.toContain("a の名前");
    a.store.repository.failPeer = false;
    await a.service.approve(id);
    await done;
    expect([online(a), online(b)]).toEqual([["b の名前"], ["a の名前"]]);
  });

  test("入れた側で保存できなければ、切って理由を投げる", async () => {
    const a = pc("a");
    const b = pc("b");
    b.store.repository.failPeer = true;
    await fails(join(b, a, await issue(a)), `いまの状態ではできません: ${disconnectNotSaved}`);
    await settle();
    expect([names(b), online(a)]).toEqual([[], []]);
    expect(net.open).toBe(0);
  });

  test("覚えた相手が新しいコードで来たら、許可を聞かず、新しい名前で保存する", async () => {
    const { a, b: first } = await connected();
    let b = first;
    b = await reopen(b, "b の新しい名前");
    const notified = a.notified.length;
    await b.service.connect(a.address, await issue(a));
    await settle();
    expect(a.notified.length).toBe(notified);
    expect(a.service.status().request).toBeUndefined();
    expect([online(a), online(b)]).toEqual([["b の新しい名前"], ["a の名前"]]);
  });

  test("覚えた相手の新しいコードで保存できなければ、切って相手の行に理由を出す", async () => {
    const { a, b } = await connected();
    a.store.repository.failPeer = true;
    b.service.stop();
    b.store.repository.peers.clear();
    b.service.start();
    const connecting = b.service.connect(a.address, await issue(a));
    await fails(connecting, notApproved);
    expect(a.service.status().request).toBeUndefined();
    expect([online(a), problems(a)]).toEqual([[], [disconnectNotSaved]]);

    a.store.repository.failPeer = false;
    await b.service.connect(a.address, await issue(a));
    await settle();
    expect([online(a), problems(a)]).toEqual([["b の名前"], [undefined]]);
  });
});

describe("許可の保存を待つ間", () => {
  async function saving() {
    const a = pc("a");
    const b = pc("b");
    const { done } = await start(b, a, await issue(a));
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const { id } = requestOf(a);
    const approved = a.service.approve(id);
    approved.catch(() => {});
    done.catch(() => {});
    await settle();
    return { a, b, done, approved, gate, id, link: lastLink() };
  }

  test("もう一度「許可」を押しても、同じ結果を待つだけで 1 回しか保存しない", async () => {
    const w = await saving();
    const again = w.a.service.approve(w.id);
    expect(online(w.a)).toEqual([]);
    w.gate.open();
    await Promise.all([w.approved, again, w.done]);
    expect(w.a.store.repository.peerSaves).toBe(1);
    expect(online(w.a)).toEqual(["b の名前"]);
  });

  test("断ると、つながず、記録も残さない", async () => {
    const w = await saving();
    w.a.service.reject(w.id);
    w.gate.open();
    await fails(w.approved, gone);
    await fails(w.done, notApproved);
    await settle();
    expect([names(w.a), roles(w.a)]).toEqual([[], []]);
    expect(w.link.accepted.sent.join("")).not.toContain("a の名前");
  });

  test.each<[string, (w: Awaited<ReturnType<typeof saving>>) => unknown, string]>([
    ["この PC をオフにする", (w) => w.a.service.stop(), off],
    ["相手が切る", (w) => w.b.service.stop(), gone],
    ["90 秒たつ", () => clock.advance(90_000), gone],
    ["90 秒のタイマーが遅れる", () => clock.jump(90_000), gone],
  ])("%sと、接続中にせず、記録は残ってよい", async (_, act, message) => {
    const w = await saving();
    await act(w);
    await settle();
    w.gate.open();
    await fails(w.approved, message);
    await settle();
    expect(online(w.a)).toEqual([]);
    expect(w.link.accepted.sent.join("")).not.toContain("a の名前");
    expect(roles(w.a)).toEqual(["出した"]);
  });
});

describe("手での接続と、待ち受け", () => {
  test("手でコードを入れてつないでいる間は、自動のつなぎ直しを止め、終わったら再開する", async () => {
    const { a, b } = await connected();
    a.service.stop();
    a.service.start();
    const code = await issue(a);
    // 覚えた相手には許可を聞かないので、返事を止めて、つないでいる途中にする
    const gate = new Gate();
    b.transport.dialGate = gate;
    const dials = b.transport.dials;
    const connecting = b.service.connect(a.address, code);
    await settle();
    expect(b.transport.dials).toBe(dials + 1);
    await clock.advance(9000);
    expect(b.transport.dials).toBe(dials + 1);
    gate.open();
    await connecting;
    await settle();
    expect([online(a), online(b)]).toEqual([["b の名前"], ["a の名前"]]);
    expect(net.open).toBe(2);
  });

  test("自動のつなぎ直しの途中で手でつなぐと、自動のほうを取り消し、失敗したら再開する", async () => {
    const { a, b } = await connected();
    b.transport.dialGate = new Gate();
    a.service.stop();
    await clock.advance(1000);
    const dials = b.transport.dials;
    const code = remote.newCode(fingerprintOf(a), new Uint8Array(16));
    secrets.push(code.secret);
    const failed = fails(b.service.connect(a.address, code), unreachable);
    await settle();
    expect(b.transport.dials).toBe(dials + 1);
    await clock.advance(10_000);
    await failed;
    b.transport.dialGate = undefined;
    a.service.start();
    await clock.advance(60_000);
    expect(online(b)).toEqual(["a の名前"]);
  });

  test("覚えた相手のための待ち受けに失敗したら文を出し、間隔をあけて試し直し、開いたら消す", async () => {
    const { a } = await connected();
    a.service.stop();
    a.transport.busy = true;
    a.service.start();
    await settle();
    expect(a.service.status().listenError).toBe(busyPort);
    await expect(a.service.issueCode()).rejects.toThrow(busyPort);
    expect(a.service.status().code).toBeUndefined();
    a.transport.busy = false;
    await clock.advance(1000);
    expect(a.service.status().listenError).toBeUndefined();
    expect([...net.listeners.keys()]).toEqual(["a"]);
  });

  test("コードの作成と待ち受けの試し直しが重なっても、待ち受けは 1 つ", async () => {
    const { a, b } = await connected();
    a.service.stop();
    await settle();
    a.transport.listenGate = new Gate();
    const listen = spyOn(a.transport, "listen");
    a.service.start();
    await settle();
    const issued = a.service.issueCode();
    await settle();
    a.transport.listenGate.open();
    await issued;
    expect(listen).toHaveBeenCalledTimes(1);
    expect(a.service.status().listenError).toBeUndefined();
    // コードを作り直しても、覚えた相手のための待ち受けは閉じない
    await issue(a);
    expect(listen).toHaveBeenCalledTimes(1);
    await clock.advance(remote.codeLifetimeMs);
    expect([...net.listeners.keys()]).toEqual(["a"]);
    expect(online(b)).toEqual(["a の名前"]);
  });

  test("中身が同じなら、RemoteChanged を増やさない", async () => {
    const { a, b } = await connected();
    const count = () => b.events.events().length;
    a.service.stop();
    await settle();
    const before = count();
    await clock.advance(5 * 60_000);
    expect(count()).toBe(before);
  });
});

async function stopped(...pcs: PC[]) {
  for (const p of pcs) p.service.stop();
  await Promise.all(pcs.map((p) => p.service.settled()));
  await settle();
}

// コードも許可もなしで、両側がつながっている
function expectJoined(a: PC, b: PC) {
  expect([online(a), online(b)]).toEqual([["b の名前"], ["a の名前"]]);
  expect([a.service.status().request, b.service.status().request]).toEqual([undefined, undefined]);
  expect([a.service.status().waitingNumber, b.service.status().waitingNumber]).toEqual([undefined, undefined]);
}

// 10 分進めたら戻っていて、そのあと接続を作り直し続けない
async function expectSettled(a: PC, b: PC) {
  await clock.advance(10 * 60_000);
  expectJoined(a, b);
  const links = net.links.length;
  await clock.advance(10 * 60_000);
  expect(net.links.length).toBe(links);
  expect(net.open).toBe(2);
}

// a がコードを出し、b が入れたあと、逆向きにもコードを入れて、両側が両方の役を持つ
async function bothRoles(): Promise<{ a: PC; b: PC }> {
  const { a, b } = await connected();
  await a.service.connect(b.address, await issue(b));
  await settle();
  expect([roles(a), roles(b)]).toEqual([["出したと入れた"], ["出したと入れた"]]);
  return { a, b };
}

describe("覚えた相手が逆向きのコードで来る", () => {
  // a が出して b が入れた 2 台で、b を開き直してから a のコードを入れ、a の保存を止める
  async function rejoining() {
    const { a, b } = await connected();
    const code = await issue(a);
    b.service.stop();
    b.service.start();
    await settle();
    return { a, b, code };
  }

  async function reversed() {
    const { a, b } = await connected();
    // a は覚えた相手なので、b は許可を聞かない
    await a.service.connect(b.address, await issue(b));
    await settle();
    return { a, b };
  }

  test("役を足し、前の役を消さない", async () => {
    const { a, b } = await reversed();
    expect([roles(a), roles(b)]).toEqual([["出したと入れた"], ["出したと入れた"]]);
  });

  test.each(["a", "b", "両方"] as const)("役を足したあと、%s を開き直しても戻り、役は残る", async (which) => {
    let { a, b } = await reversed();
    if (which === "両方") {
      await stopped(a, b);
      a.service.start();
      b.service.start();
    }
    if (which === "a") a = await reopen(a);
    if (which === "b") b = await reopen(b);
    await expectSettled(a, b);
    expect([roles(a), roles(b)]).toEqual([["出したと入れた"], ["出したと入れた"]]);
  });

  test("保存中に切れても、前の役が残り、戻る", async () => {
    const { a, b, code } = await rejoining();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    void b.service.connect(a.address, code).catch(() => {});
    await settle();
    lastLink().dialed.close();
    await settle();
    gate.open();
    await expectSettled(a, b);
  });

  test("入れた側の保存に失敗しても、前の役が残り、戻る", async () => {
    const { a, b, code } = await rejoining();
    b.store.repository.failPeer = true;
    void b.service.connect(a.address, code).catch(() => {});
    await settle();
    b.store.repository.failPeer = false;
    await expectSettled(a, b);
  });

  test("出した側の hello が届く前に切れても、戻る", async () => {
    const { a, b, code } = await rejoining();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    void b.service.connect(a.address, code).catch(() => {});
    await settle();
    lastLink().dialed.hold();
    gate.open();
    await settle();
    lastLink().dialed.close();
    await expectSettled(a, b);
  });

  test.each(["a", "b"] as const)(
    "%s がコードを先に出していても、通信が知らせなしに途絶えたあとの逆向きのコードで戻る",
    async (first) => {
      const a = pc("a");
      const b0 = pc("b");
      // 鍵を作った順が指紋の大小になる
      for (const p of first === "a" ? [a, b0] : [b0, a]) await issue(p);
      await join(b0, a, await issue(a));
      const { dialed, accepted } = lastLink();
      dialed.other = undefined;
      accepted.other = undefined;
      const b = await reopen(b0);
      void b.service.connect(a.address, await issue(a)).catch(() => {});
      await settle();
      await expectSettled(a, b);
    },
  );

  test("オフにしてオンにしたあとで覚え直しの保存が失敗しても、相手の行に文を出さない", async () => {
    const { a, b, code } = await rejoining();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    void b.service.connect(a.address, code).catch(() => {});
    await settle();
    a.service.stop();
    a.service.start();
    a.store.repository.failPeer = true;
    gate.open();
    await settle();
    expect(problems(a)).toEqual([undefined]);
  });

  test("覚え直しの保存中にオフにすると、つながず、残さない", async () => {
    const { a, b, code } = await rejoining();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    void b.service.connect(a.address, code).catch(() => {});
    await settle();
    a.service.stop();
    gate.open();
    await stopped(a, b);
    expect([net.open, net.listeners.size, clock.pending]).toEqual([0, 0, 0]);
    expect(roles(a)).toEqual(["出した"]);
  });

  test("覚え直しの保存中に切れると、接続中にしない", async () => {
    const { a, b, code } = await rejoining();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    void b.service.connect(a.address, code).catch(() => {});
    await settle();
    b.service.stop();
    await settle();
    gate.open();
    await settle();
    expect(online(a)).toEqual([]);
    expect(net.open).toBe(0);
  });

  test("出した側の役があるので待ち受けの文は残り、開けたら消える", async () => {
    const { a, b } = await connected();
    a.service.stop();
    a.transport.busy = true;
    a.service.start();
    await settle();
    await a.service.connect(b.address, await issue(b));
    await settle();
    expect(roles(a)).toEqual(["出したと入れた"]);
    expect(a.service.status().listenError).toBe(busyPort);
    a.transport.busy = false;
    await clock.advance(60_000);
    expect(a.service.status().listenError).toBeUndefined();
  });
});

describe("両方の役を持つ 2 台", () => {
  const ends = ["1 本目の出した側", "1 本目の入れた側", "2 本目の出した側", "2 本目の入れた側"] as const;
  const orders = ends.flatMap((a) =>
    ends.flatMap((b) =>
      ends.flatMap((c) => ends.filter((d) => new Set([a, b, c, d]).size === 4).map((d) => [a, b, c, d])),
    ),
  );

  test("同時につなぎに行き、行の届く順を入れ替えても、同じ 1 本が残って作り直し続けない", async () => {
    for (const firstToStart of ["a", "b"] as const) {
      for (const order of orders) {
        net = new FakeNetwork();
        clock = new FakeClock();
        const { a, b } = await bothRoles();
        await stopped(a, b);
        // 両側が待ち受けてから、同時につなぎに行かせる
        const gate = new Gate();
        for (const p of [a, b]) p.transport.dialGate = gate;
        for (const p of firstToStart === "a" ? [a, b] : [b, a]) p.service.start();
        await settle();
        const before = net.links.length;
        net.holdNew = true;
        gate.open();
        await settle();
        net.holdNew = false;
        const [one, two] = net.links.slice(before);
        if (one === undefined || two === undefined) throw new Error("接続が 2 本でない");
        const byName = {
          "1 本目の出した側": one.accepted,
          "1 本目の入れた側": one.dialed,
          "2 本目の出した側": two.accepted,
          "2 本目の入れた側": two.dialed,
        };
        for (const end of order) {
          byName[end].release();
          await settle();
        }
        expectJoined(a, b);
        expect(net.open).toBe(2);
        await clock.advance(10 * 60_000);
        expectJoined(a, b);
        expect(net.links.length).toBe(before + 2);
        await stopped(a, b);
      }
    }
  });

  // 鍵は a が先に作るので、a の指紋が小さい。残っている接続は a が出したもの
  test.each(["a", "b"] as const)(
    "30 秒を超えてから %s が黙って落ちて開き直すと、すぐ新しい接続に替わる",
    async (which) => {
      let { a, b } = await bothRoles();
      await clock.advance(31_000);
      for (const { dialed, accepted } of net.links) {
        dialed.other = undefined;
        accepted.other = undefined;
      }
      const links = net.links.length;
      if (which === "a") a = await reopen(a);
      else b = await reopen(b);
      expectJoined(a, b);
      await clock.advance(10 * 60_000);
      expectJoined(a, b);
      expect(net.links.length).toBe(links + 1);
    },
  );

  test.each(["a", "b"] as const)("つながってすぐ %s が黙って落ちて開き直しても、1 分で落ち着く", async (which) => {
    let { a, b } = await bothRoles();
    for (const { dialed, accepted } of net.links) {
      dialed.other = undefined;
      accepted.other = undefined;
    }
    if (which === "a") a = await reopen(a);
    else b = await reopen(b);
    await clock.advance(60_000);
    expectJoined(a, b);
    const links = net.links.length;
    await clock.advance(10 * 60_000);
    expectJoined(a, b);
    expect(net.links.length).toBe(links);
  });
});

describe("許可の保存中に断る", () => {
  // b がコードを入れ、a が許可して、a の保存を止めている
  // before は、許可の保存を始める前に行う(保存の間の connect は、鍵を待つので進まない)
  async function saving(before: (a: PC, b: PC) => Promise<unknown> = async () => {}) {
    const a = pc("a");
    const b = pc("b");
    const { done } = await start(b, a, await issue(a));
    done.catch(() => {});
    await before(a, b);
    const save = new Gate();
    a.store.repository.saveGate = save;
    const { id } = requestOf(a);
    const approved = a.service.approve(id);
    approved.catch(() => {});
    await settle();
    return { a, b, done, approved, save, id };
  }

  // a が b のコードも入れて、b の許可を待っている
  async function savingBoth() {
    const manual: { done?: Promise<void> } = {};
    const w = await saving(async (a, b) => {
      manual.done = (await start(a, b, await issue(b))).done;
    });
    return { ...w, manual: manual.done! };
  }

  // 指紋は b のもので、hello から始める
  async function helloAs(b: PC, to: PC) {
    const identity = b.store.repository.identity;
    if (identity === undefined) throw new Error("鍵が無い");
    const conn = await new FakeTransport(net, "raw").dial(identity, to.address, new AbortController().signal);
    const received: string[] = [];
    conn.start((line) => received.push(line));
    conn.send(JSON.stringify(hello([1])));
    await settle();
    return { conn, received };
  }

  test("記録が消える前に hello が来ても、返さない", async () => {
    const w = await saving();
    const c = pc("c");
    // 覚えた相手がもう 1 台いて、a は待ち受けたまま
    w.a.store.repository.saveGate = undefined;
    w.a.service.reject(w.id);
    w.save.open();
    await settle();
    await join(c, w.a, await issue(w.a));
    const { done } = await start(w.b, w.a, await issue(w.a));
    done.catch(() => {});
    const save = new Gate();
    const remove = new Gate();
    w.a.store.repository.saveGate = save;
    const { id } = requestOf(w.a);
    const approved = w.a.service.approve(id);
    approved.catch(() => {});
    await settle();
    w.a.service.reject(id);
    w.a.store.repository.saveGate = remove;
    save.open();
    await settle();
    // 保存は済んで、記録はまだ消えていない
    expect(w.a.store.repository.peers.size).toBe(2);
    const { conn, received } = await helloAs(w.b, w.a);
    expect([received, conn.isClosed]).toEqual([[], true]);
    expect(states(w.a)).toEqual([
      ["c の名前", true, undefined],
      ["b の名前", false, undefined],
    ]);
    // 許可の結果は、記録が消えるまで返さない
    let answered = false;
    approved.catch(() => {
      answered = true;
    });
    await settle();
    expect(answered).toBe(false);
    remove.open();
    await fails(approved, gone);
    expect(w.a.store.repository.peers.size).toBe(1);
    expect(online(w.a)).toEqual(["c の名前"]);
  });

  test("消せなければ、覚えていないままにし、新しいコードと許可で覚え直すと戻る", async () => {
    const w = await saving();
    w.a.store.repository.failRemove = true;
    w.a.service.reject(w.id);
    w.save.open();
    await fails(w.approved, gone);
    await fails(w.done, notApproved);
    await settle();
    expect(roles(w.a)).toEqual(["出した"]);
    expect([states(w.a), net.listeners.size]).toEqual([[["b の名前", false, notRemoved]], 0]);
    // オフにしてオンにしても、覚えていないまま
    await stopped(w.a);
    w.a.service.start();
    await settle();
    expect([states(w.a), net.listeners.size]).toEqual([[["b の名前", false, notRemoved]], 0]);

    const code = await issue(w.a);
    const { conn, received } = await helloAs(w.b, w.a);
    expect([received, conn.isClosed]).toEqual([[], true]);
    // 覚えた相手ではないので、許可を聞く
    const again = await start(w.b, w.a, code);
    await w.a.service.approve(requestOf(w.a).id);
    await again.done;
    expect([online(w.a), online(w.b)]).toEqual([["b の名前"], ["a の名前"]]);
    await clock.advance(remote.codeLifetimeMs);
    expect([...net.listeners.keys()]).toEqual(["a"]);
  });

  test("手で入れたコードの接続が許可を待っていれば、閉じて、記録も残さない", async () => {
    const w = await savingBoth();
    w.a.service.reject(w.id);
    await fails(w.manual, rejectedHere);
    w.save.open();
    await fails(w.approved, gone);
    await expectNever(w.a, w.b);
  });

  test("手で入れたコードの接続がつなぎかけなら、つながってすぐ閉じ、1 行も送らない", async () => {
    const dial = new Gate();
    const manual: { done?: Promise<void> } = {};
    const w = await saving(async (a, b) => {
      const code = await issue(b);
      a.transport.dialGate = dial;
      manual.done = (await start(a, b, code)).done;
    });
    w.a.service.reject(w.id);
    dial.open();
    await fails(manual.done!, rejectedHere);
    expect(lastLink().dialed.sent).toEqual([]);
    w.save.open();
    await fails(w.approved, gone);
    await expectNever(w.a, w.b);
  });

  test("逆向きの接続の保存が後ろに並んでいても、記録を残さない", async () => {
    const w = await savingBoth();
    await w.b.service.approve(requestOf(w.b).id);
    await settle();
    w.a.service.reject(w.id);
    w.save.open();
    await fails(w.approved, gone);
    await fails(w.manual, rejectedHere);
    await expectNever(w.a, w.b);
  });

  test("消せずに残った役は、新しいコードで覚え直しても戻らない", async () => {
    const w = await savingBoth();
    await w.b.service.approve(requestOf(w.b).id);
    await settle();
    w.a.store.repository.failRemove = true;
    w.a.service.reject(w.id);
    w.save.open();
    await fails(w.approved, gone);
    await fails(w.manual, rejectedHere);
    expect(roles(w.a)).toEqual(["入れた"]);
    // 覚えていないので、自動ではつなぎに行かない
    const dials = w.a.transport.dials;
    await clock.advance(10 * 60_000);
    expect(w.a.transport.dials).toBe(dials);
    const again = await start(w.b, w.a, await issue(w.a));
    await w.a.service.approve(requestOf(w.a).id);
    await again.done;
    expect(roles(w.a)).toEqual(["出した"]);
    expect(names(w.a)).toEqual(["b の名前"]);
  });

  test("消せなくても、この PC が相手の新しいコードを入れれば覚え直す", async () => {
    const w = await saving();
    w.a.store.repository.failRemove = true;
    w.a.service.reject(w.id);
    w.save.open();
    await fails(w.approved, gone);
    await join(w.a, w.b, await issue(w.b));
    await settle();
    expect(states(w.a)).toEqual([["b の名前", true, undefined]]);
    expect(roles(w.a)).toEqual(["入れた"]);
    expect([online(w.a), online(w.b)]).toEqual([["b の名前"], ["a の名前"]]);
  });

  // a が b のコードを入れた(保存が遅れ、手での接続は切れる)あと、自動のつなぎ直しが b を向いている。
  // a には b の許可を待つ要求がある。before は、切れたあと、つなぎ直しのタイマーが動く前に行う
  async function rejoining(before: (a: PC) => void = () => {}) {
    const a = pc("a");
    const b = pc("b");
    const { done: toA } = await start(b, a, await issue(a));
    const { done: toB } = await start(a, b, await issue(b));
    const first = new Gate();
    a.store.repository.saveGate = first;
    await b.service.approve(requestOf(b).id);
    await settle();
    lastLink().accepted.close();
    await settle();
    before(a);
    a.store.repository.saveGate = undefined;
    first.open();
    await toB;
    await clock.advance(1000);
    const save = new Gate();
    a.store.repository.saveGate = save;
    const { id } = requestOf(a);
    const approved = a.service.approve(id);
    approved.catch(() => {});
    await settle();
    a.service.reject(id);
    save.open();
    await fails(approved, gone);
    await fails(toA, notApproved);
    return { a, b };
  }

  test("つなぎ直しの途中に断ると、あとで dial が返っても、つながらない", async () => {
    const dial = new Gate();
    const { a, b } = await rejoining((a) => {
      a.transport.dialGate = dial;
    });
    a.transport.dialGate = undefined;
    dial.open();
    await settle();
    await expectNever(a, b);
  });

  test("断ったあとは、タイマーからもつなぎに行かない", async () => {
    // 届かないので、つなぎ直しはタイマーを待っている
    const listeners = new Map(net.listeners);
    const { a, b } = await rejoining(() => net.listeners.delete("b"));
    for (const [host, listener] of listeners) if (host === "b") net.listeners.set(host, listener);
    const dials = a.transport.dials;
    await expectNever(a, b);
    expect(a.transport.dials).toBe(dials);
  });

  test("1 回目の断りの記録が消えても、2 回目の断りは、記録が消えるまで覚えていないまま", async () => {
    const a = pc("a");
    const b = pc("b");
    const c = pc("c");
    // 覚えた相手がもう 1 台いて、a は待ち受けたまま
    await join(c, a, await issue(a));
    const gates = { save1: new Gate(), remove1: new Gate(), save2: new Gate(), remove2: new Gate() };
    await start(b, a, await issue(a));
    a.store.repository.saveGate = gates.save1;
    const first = requestOf(a).id;
    const approved1 = a.service.approve(first);
    approved1.catch(() => {});
    await settle();
    // 次のコードの用意は、1 回目の保存と消去の間に並ぶ
    const issuing = a.service.issueCode();
    await settle();
    a.service.reject(first);
    a.store.repository.saveGate = gates.remove1;
    gates.save1.open();
    await issuing;
    await start(b, a, remote.parseCode(a.service.status().code!));
    const second = requestOf(a).id;
    const approved2 = a.service.approve(second);
    approved2.catch(() => {});
    await settle();
    a.service.reject(second);
    a.store.repository.saveGate = gates.save2;
    gates.remove1.open();
    await settle();
    a.store.repository.saveGate = gates.remove2;
    gates.save2.open();
    await settle();
    const { conn, received } = await helloAs(b, a);
    expect([received, conn.isClosed]).toEqual([[], true]);
    gates.remove2.open();
    await fails(approved2, gone);
  });

  // 断った相手とはつながらず、記録も残らない
  async function expectNever(a: PC, b: PC) {
    await clock.advance(10 * 60_000);
    expect([names(a), roles(a)]).toEqual([[], []]);
    expect([online(b), net.open]).toEqual([[], 0]);
  }
});

describe("つなぎ直した接続", () => {
  test("返事が来なければ 10 秒で諦め、また試す", async () => {
    const { a, b } = await connected();
    const identity = a.store.repository.identity!;
    a.service.stop();
    await serve(identity, "a", () => undefined);
    await clock.advance(1000);
    const { dialed } = lastLink();
    const dials = b.transport.dials;
    await clock.advance(9999);
    expect(dialed.isClosed).toBe(false);
    await clock.advance(1);
    expect(dialed.isClosed).toBe(true);
    await clock.advance(2000);
    expect(b.transport.dials).toBe(dials + 1);
  });

  test.each(["dialed", "accepted"] as const)("ping を送り、45 秒の無音で切る(%s の側)", async (end) => {
    const { a, b: before } = await connected();
    const b = await reopen(before);
    expect([online(a), online(b)]).toEqual([["b の名前"], ["a の名前"]]);
    const link = lastLink();
    expect(link.accepted.trusted).toBe(true);
    link[end].hold();
    await clock.advance(44_999);
    expect(link[end].sent.filter((line) => line.includes('"ping"'))).toHaveLength(2);
    expect(link[end].isClosed).toBe(false);
    await clock.advance(1);
    expect(link[end].isClosed).toBe(true);
  });
});

describe("手での接続の間の自動のつなぎ直し", () => {
  const code = (to: PC) => {
    const made = remote.newCode(fingerprintOf(to), new Uint8Array(16));
    secrets.push(made.secret);
    return made;
  };

  test("つなぎかけの自動のほうは取り消し、2 本つながない", async () => {
    const { a, b } = await connected();
    a.service.stop();
    a.service.start();
    const offered = await issue(a);
    const gate = new Gate();
    b.transport.dialGate = gate;
    await clock.advance(1000);
    const links = net.links.length;
    const manual = await start(b, a, offered);
    gate.open();
    await manual.done;
    await settle();
    expect(net.links.length).toBe(links + 1);
  });

  test("別の出来事があっても、自動のタイマーを始めない", async () => {
    const { a, b } = await connected();
    a.service.stop();
    await settle();
    b.transport.dialGate = new Gate();
    const first = await start(b, a, code(a));
    const timers = clock.pending;
    b.transport.dialGate = undefined;
    await fails(b.service.connect(a.address, code(a)), "いまの状態ではできません: 相手の PC に届きません");
    expect(clock.pending).toBe(timers);
    b.service.stop();
    await fails(first.done, off);
  });

  test("オフにしてオンにしても、手での接続が終わるまで自動でつなぎに行かない", async () => {
    const { a, b } = await connected();
    a.service.stop();
    await settle();
    const gate = new Gate();
    b.transport.dialGate = gate;
    b.transport.ignoreAbort = true;
    const first = await start(b, a, code(a));
    b.service.stop();
    const dials = b.transport.dials;
    b.service.start();
    await settle();
    expect(b.transport.dials).toBe(dials);
    gate.open();
    await first.done.catch(() => {});
    await settle();
    expect(b.transport.dials).toBeGreaterThan(dials);
  });
});

test("入れた側の保存中に切れたら、接続中にせず、あとでつなぎ直す", async () => {
  const a = pc("a");
  const b = pc("b");
  const gate = new Gate();
  const { done } = await start(b, a, await issue(a));
  b.store.repository.saveGate = gate;
  await a.service.approve(requestOf(a).id);
  await settle();
  a.service.stop();
  await settle();
  gate.open();
  await done;
  await settle();
  expect([names(b), online(b)]).toEqual([["a の名前"], []]);
  a.service.start();
  await clock.advance(60_000);
  expect(online(b)).toEqual(["a の名前"]);
});

test("待ち受けの仕事が続けて並んでも、失敗したあとは試し直しまで待ち受けない", async () => {
  const { a, b } = await bothRoles();
  await stopped(a, b);
  a.transport.busy = true;
  a.transport.listenGate = new Gate();
  const listen = spyOn(a.transport, "listen");
  a.service.start();
  // 1 回目の待ち受けの途中で、つなぎ直しの失敗がもう 1 回待ち受けを並べる
  await settle();
  a.transport.listenGate.open();
  await settle();
  expect(listen).toHaveBeenCalledTimes(1);
  expect(clock.pending).toBe(2);
});

test.each([
  ["small", "large"],
  ["large", "small"],
] as const)("互いのコードで %s の保存が遅れても、開き直すとつながる", async (first) => {
  let small = pc("a");
  let large = pc("b");
  const smallCode = await issue(small);
  const largeCode = await issue(large);
  const { done: toSmall } = await start(large, small, smallCode);
  const { done: toLarge } = await start(small, large, largeCode);
  const [one, other] = first === "small" ? [small, large] : [large, small];
  const otherId = requestOf(other).id;
  const gate = new Gate();
  other.store.repository.saveGate = gate;
  const approved = other.service.approve(otherId);
  approved.catch(() => {});
  await one.service.approve(requestOf(one).id);
  await settle();
  gate.open();
  await Promise.allSettled([approved, toSmall, toLarge]);

  small = await reopen(small);
  large = await reopen(large);
  await expectSettled(small, large);
});

// 10 分たっても、2 台はつながらない
async function apart(a: PC, b: PC) {
  await clock.advance(10 * 60_000);
  expect([online(a), online(b), net.open]).toEqual([[], [], 0]);
}

// 両側を順に開き直しても、つながらない
async function apartAfterReopen(a: PC, b: PC) {
  await apart(a, b);
  a = await reopen(a);
  await apart(a, b);
  b = await reopen(b);
  await apart(a, b);
}

describe("取り消し", () => {
  test.each(["出した側", "入れた側"] as const)(
    "%sから取り消すと、その場で切れ、両側の一覧と記録から消えて戻らない",
    async (which) => {
      const { a, b } = await connected();
      const [from, to] = which === "出した側" ? [a, b] : [b, a];
      const end = which === "出した側" ? lastLink().accepted : lastLink().dialed;
      const done = revoke(from, to);
      // すぐ切らず、送ったものを流してから切る
      expect([end.sent.at(-1), end.finished]).toEqual([JSON.stringify({ type: "revoked" }), true]);
      // 呼んだ区間で切れて、消し終わるまでは切断中で残る
      expect(states(from)).toEqual([[to.name, false, undefined]]);
      await done;
      await settle();
      expect([names(a), names(b), records(a), records(b)]).toEqual([[], [], 0, 0]);
      expect([net.listeners.size, clock.pending]).toEqual([0, 0]);
      await apartAfterReopen(a, b);
      expect([records(a), records(b)]).toEqual([0, 0]);
    },
  );

  test.each(["a", "b"] as const)("両方の役を持つ 2 台で、%s がつながっているときに取り消す", async (which) => {
    const { a, b } = await bothRoles();
    const [from, to] = which === "a" ? [a, b] : [b, a];
    await revoke(from, to);
    await settle();
    expect([records(a), records(b)]).toEqual([0, 0]);
    await apartAfterReopen(a, b);
  });

  test.each(["a", "b"] as const)(
    "両方の役を持つ 2 台で、%s が切れているときに取り消すと、もう片方に残るがつながらない",
    async (which) => {
      let { a, b } = await bothRoles();
      await stopped(a, b);
      const [from, to] = which === "a" ? [a, b] : [b, a];
      from.service.start();
      await settle();
      await revoke(from, to);
      expect([records(from), records(to)]).toEqual([0, 1]);
      const before = net.links.length;
      to.service.start();
      await apart(a, b);
      // 取り消した側は、相手の hello に 1 行も返さず、自分からもつなぎに行かない
      expect(net.links.slice(before).map((l) => l.accepted.sent)).toEqual(net.links.slice(before).map(() => []));
      a = await reopen(a);
      await apart(a, b);
      b = await reopen(b);
      await apart(a, b);
    },
  );

  test("切れている間に取り消すと、入れた側には取り消された可能性の文が出て、そちらでも取り消すと消える", async () => {
    const { a, b } = await connected();
    b.service.stop();
    await settle();
    await revoke(a, b);
    b.service.start();
    // a は待ち受けていないので、コードを出して、待ち受けている間にする
    await issue(a);
    await clock.advance(60_000);
    expect(states(b)).toEqual([[a.name, false, maybeRevoked]]);
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    const published = b.events.events().length;
    const revoked = revoke(b, a);
    // 消している間は、前の理由を出さない
    expect(states(b)).toEqual([[a.name, false, undefined]]);
    expect(b.events.events()).toHaveLength(published + 1);
    gate.open();
    await revoked;
    expect([names(b), records(b)]).toEqual([[], 0]);
    await apart(a, b);
  });

  test("消せなければ、切ったまま一覧に残して投げ、もう一度取り消すと消える", async () => {
    const { a, b } = await connected();
    a.store.repository.failRemove = true;
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const failed = revoke(a, b);
    failed.catch(() => {});
    await settle();
    const published = a.events.events().length;
    gate.open();
    await fails(failed, notRemovedError);
    expect(a.events.events()).toHaveLength(published + 1);
    await settle();
    expect(states(a)).toEqual([[b.name, false, notRemoved]]);
    expect([names(b), records(a)]).toEqual([[], 1]);
    await apart(a, b);
    a.store.repository.failRemove = false;
    await revoke(a, b);
    expect([names(a), records(a)]).toEqual([[], 0]);
  });

  test.each(["出した側", "入れた側"] as const)(
    "%sで消せなければ、オフにしてオンにしても、待ち受けもつなぎ直しも始めない",
    async (which) => {
      const { a, b } = await connected();
      const [from, to] = which === "出した側" ? [a, b] : [b, a];
      // 相手の記録は残しておく
      to.service.stop();
      await settle();
      from.store.repository.failRemove = true;
      await fails(revoke(from, to), notRemovedError);
      from.service.stop();
      from.service.start();
      await settle();
      expect(states(from)).toEqual([[to.name, false, notRemoved]]);
      expect([net.listeners.size, clock.pending]).toEqual([0, 0]);
      const dials = from.transport.dials;
      to.service.start();
      await apart(a, b);
      expect(from.transport.dials).toBe(dials);
    },
  );

  test("消せなかった相手は、新しいコードでは許可を聞き、覚え直すと自動でつなぎ直せる", async () => {
    const { a, b: before } = await connected();
    a.store.repository.failRemove = true;
    await fails(revoke(a, before), notRemovedError);
    const code = await issue(a);
    const again = await start(before, a, code);
    await a.service.approve(requestOf(a).id);
    await again.done;
    expect(states(a)).toEqual([[before.name, true, undefined]]);
    const b = await reopen(before);
    await clock.advance(60_000);
    expectJoined(a, b);
  });

  test("もう記録の無い相手の取り消しは、何もせず成功する", async () => {
    const { a, b } = await connected();
    await Promise.all([revoke(a, b), revoke(b, a)]);
    await revoke(a, b);
    expect([records(a), records(b), a.service.status().peers]).toEqual([0, 0, []]);
  });

  test("オフの間と、鍵の置き場所が使えない間は、断る", async () => {
    const { a, b } = await connected();
    a.service.stop();
    await fails(revoke(a, b), off);
    a.store.lock.busy = true;
    a.service.start();
    await settle();
    await fails(revoke(a, b), `いまの状態ではできません: ${blockedByOther}`);
    expect(records(a)).toBe(1);
  });

  test("1 台を取り消しても、もう 1 台の接続と記録は変わらない", async () => {
    const { a, b } = await connected();
    const c = pc("c");
    await join(c, a, await issue(a));
    await revoke(a, b);
    await settle();
    expect([states(a), states(c), records(a)]).toEqual([[[c.name, true, undefined]], [[a.name, true, undefined]], 1]);
    // c から届いた revoked は、c の記録だけを消す
    await revoke(c, a);
    await settle();
    expect([names(a), records(a)]).toEqual([[], 0]);
  });

  test("最後の出した役の相手を取り消すと、待ち受けの文と試し直しも消える", async () => {
    const { a, b } = await connected();
    await stopped(a, b);
    a.transport.busy = true;
    a.service.start();
    await settle();
    expect(a.service.status().listenError).toBe(busyPort);
    await revoke(a, b);
    expect([a.service.status().listenError, clock.pending]).toEqual([undefined, 0]);
  });

  test("待ち受けの途中で最後の相手を取り消すと、失敗しても文も試し直しも出さない", async () => {
    const { a, b } = await connected();
    await stopped(a, b);
    a.transport.busy = true;
    a.transport.listenGate = new Gate();
    a.service.start();
    await settle();
    await revoke(a, b);
    a.transport.listenGate.open();
    await settle();
    expect([a.service.status().listenError, clock.pending]).toEqual([undefined, 0]);
  });

  test("つなぎ直しの途中に取り消すと、あとで dial が返っても、つながらない", async () => {
    const { a, b } = await connected();
    b.service.stop();
    b.service.start();
    await settle();
    a.service.stop();
    a.service.start();
    await settle();
    const gate = new Gate();
    b.transport.dialGate = gate;
    b.transport.ignoreAbort = true;
    await clock.advance(2000);
    await revoke(b, a);
    gate.open();
    await settle();
    await apart(a, b);
    expect(lastLink().dialed.sent).toEqual([]);
  });

  test.each(["paired", "つなぎかけ"] as const)("手で入れたコードの接続(%s)は、取り消すと閉じる", async (at) => {
    const { a, b } = await connected();
    const code = await issue(b);
    const gate = new Gate();
    // b は a を覚えているので、許可を聞かずに返すので、行を止めて待たせる
    if (at === "paired") net.holdNew = true;
    else a.transport.dialGate = gate;
    const manual = await start(a, b, code);
    const pending = at === "paired" ? lastLink().dialed : undefined;
    await revoke(a, b);
    gate.open();
    await fails(manual.done, gone);
    // つながる前の接続には、revoked を送らない
    expect(pending?.sent.filter((line) => line.includes("revoked")) ?? []).toEqual([]);
    expect([names(a), records(a)]).toEqual([[], 0]);
  });

  test("許可の保存中に取り消すと、記録が残らず、つながらない", async () => {
    const a = pc("a");
    const b = pc("b");
    const { done } = await start(b, a, await issue(a));
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const approved = a.service.approve(requestOf(a).id);
    approved.catch(() => {});
    await settle();
    const revoked = revoke(a, b);
    gate.open();
    await revoked;
    await fails(approved, gone);
    await fails(done, notApproved);
    expect([names(a), records(a), records(b)]).toEqual([[], 0, 0]);
    await apart(a, b);
  });

  test("消せなかった取り消しは、その前に始めた許可の保存が終わっても外れない", async () => {
    const a = pc("a");
    const b = pc("b");
    await start(b, a, await issue(a));
    const save = new Gate();
    a.store.repository.saveGate = save;
    const approved = a.service.approve(requestOf(a).id);
    approved.catch(() => {});
    await settle();
    // 接続が先に切れて、許可の待ちは無くなっている
    lastLink().dialed.close();
    await settle();
    a.store.repository.failRemove = true;
    const revoked = revoke(a, b);
    revoked.catch(() => {});
    save.open();
    await fails(revoked, notRemovedError);
    await fails(approved, gone);
    expect(states(a)).toEqual([[b.name, false, notRemoved]]);
  });

  test("入れた側の保存中に取り消すと、記録が残らず、両側から消える", async () => {
    const a = pc("a");
    const b = pc("b");
    const gate = new Gate();
    const { done } = await start(b, a, await issue(a));
    b.store.repository.saveGate = gate;
    await a.service.approve(requestOf(a).id);
    await settle();
    const revoked = revoke(b, a);
    gate.open();
    await revoked;
    await fails(done, gone);
    await settle();
    expect([names(a), names(b), records(a), records(b)]).toEqual([[], [], 0, 0]);
    await apart(a, b);
  });

  test("覚え直しの保存中に取り消すと、記録が残らず、つながらない", async () => {
    const { a, b } = await connected();
    const code = await issue(a);
    b.service.stop();
    b.service.start();
    await settle();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const again = await start(b, a, code);
    const revoked = revoke(a, b);
    gate.open();
    await revoked;
    await again.done.catch(() => {});
    await settle();
    expect([names(a), records(a)]).toEqual([[], 0]);
    await apart(a, b);
  });

  test("消し終わったら、1 回知らせる", async () => {
    const { a, b } = await connected();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const revoked = revoke(a, b);
    await settle();
    const published = a.events.events().length;
    gate.open();
    await revoked;
    await settle();
    expect(names(a)).toEqual([]);
    expect(a.events.events()).toHaveLength(published + 1);
  });

  test("別の接続がつながっていても、取り消すと、待っていた手の接続は失敗する", async () => {
    const a = pc("a");
    const b = pc("b");
    // a は b の許可を待つ
    const waiting = await start(a, b, await issue(b));
    const code = await issue(a);
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    await start(b, a, code);
    await a.service.approve(requestOf(a).id);
    await settle();
    expect(online(a)).toEqual([b.name]);
    const revoked = revoke(a, b);
    gate.open();
    await revoked;
    await fails(waiting.done, gone);
    await settle();
    expect([names(a), names(b)]).toEqual([[], []]);
  });

  test("覚え直しの保存中に取り消した相手には、保存に失敗した文を残さない", async () => {
    const { a, b } = await connected();
    const code = await issue(a);
    b.service.stop();
    b.service.start();
    await settle();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    a.store.repository.failPeer = true;
    await start(b, a, code);
    const revoked = revoke(a, b);
    gate.open();
    await revoked;
    await settle();
    // 覚え直して、切れた状態にすると、残った文が見える
    a.store.repository.failPeer = false;
    a.store.repository.saveGate = undefined;
    await start(b, a, await issue(a));
    const save = new Gate();
    a.store.repository.saveGate = save;
    const approved = a.service.approve(requestOf(a).id);
    approved.catch(() => {});
    await settle();
    lastLink().dialed.close();
    await settle();
    save.open();
    await approved.catch(() => {});
    await settle();
    expect(states(a)).toEqual([[b.name, false, undefined]]);
  });

  test.each<[string, (p: PC) => void]>([
    ["オフ", (p) => p.service.stop()],
    [
      "オフにしてオン",
      (p) => {
        p.service.stop();
        p.service.start();
      },
    ],
    ["終了", (p) => p.service.close()],
  ])("取り消しの保存中の%sでも、settled は消し終わるのを待ち、記録が残らない", async (_, act) => {
    const { a, b } = await connected();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const revoked = revoke(a, b);
    await settle();
    act(a);
    let settled = false;
    const waiting = a.service.settled().then(() => {
      settled = true;
    });
    await settle();
    expect(settled).toBe(false);
    gate.open();
    await revoked;
    await waiting;
    await settle();
    expect([names(a), records(a)]).toEqual([[], 0]);
    await apart(a, b);
  });
});

describe("相手から届く revoked", () => {
  const revoked = JSON.stringify({ type: "revoked" });

  test("受けた側で消せなければ、取り消す側と同じ扱いになる", async () => {
    const { a, b } = await bothRoles();
    b.store.repository.failRemove = true;
    await revoke(a, b);
    await settle();
    expect(states(b)).toEqual([[a.name, false, notRemoved]]);
    await apart(a, b);
    b.store.repository.failRemove = false;
    await revoke(b, a);
    expect([names(b), records(b)]).toEqual([[], 0]);
  });

  test.each(["dialed", "accepted"] as const)(
    "両方の役を持つ 2 台で、%s の端から届くと、受けた側が記録を消し、どちらを開き直してもつながらない",
    async (from) => {
      const { a, b } = await bothRoles();
      const link = net.links.find((l) => !l.dialed.isClosed);
      if (link === undefined) throw new Error("接続が無い");
      // 相手の端から、取り消さずに revoked だけを送る
      link[from].send(revoked);
      await settle();
      expect(records(a) + records(b)).toBe(1);
      await apartAfterReopen(a, b);
    },
  );

  test("覚えた相手から hello の前に届いても、記録は残り、接続は切れる", async () => {
    const { a, b } = await connected();
    b.service.stop();
    await settle();
    const identity = b.store.repository.identity!;
    const conn = await b.transport.dial(identity, a.address, new AbortController().signal);
    conn.start(() => {});
    conn.send(revoked);
    await settle();
    expect([names(a), records(a), conn.isClosed]).toEqual([[b.name], 1, true]);
  });

  test("入れた側の保存中に届くと、保存のあとで消え、つながらない", async () => {
    const a = pc("a");
    const b = pc("b");
    const gate = new Gate();
    const { done } = await start(b, a, await issue(a));
    b.store.repository.saveGate = gate;
    await a.service.approve(requestOf(a).id);
    await settle();
    lastLink().accepted.send(revoked);
    await settle();
    gate.open();
    await fails(done, refused);
    await settle();
    expect([names(b), records(b)]).toEqual([[], 0]);
    await clock.advance(10 * 60_000);
    expect(online(b)).toEqual([]);
  });

  test("許可の前と、番号の確かめの前に届いても、記録には何も起きない", async () => {
    const a = pc("a");
    const c = pc("c");
    await join(c, a, await issue(a));
    const code = await issue(a);
    const early = await raw(a);
    await early.send({ type: "revoked" });
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send({ type: "revoked" });
    await peer.send(hello([1]));
    await peer.send({ type: "revoked" });
    await a.service.approve(requestOf(a).id);
    expect([names(a), records(a), online(a)]).toEqual([[c.name, "生の PC"], 2, [c.name, "生の PC"]]);
  });

  test("入れた側で、相手の許可の前に届いても、記録には何も起きない", async () => {
    const { a, b } = await connected();
    const identity = a.store.repository.identity!;
    a.service.stop();
    await settle();
    await serve(identity, "a", (type) => (type === "pair" ? { type: "revoked" } : undefined));
    const made = remote.newCode(fingerprintOf(a), new Uint8Array(16));
    secrets.push(made.secret);
    await fails(b.service.connect(a.address, made), refused);
    expect([names(b), records(b)]).toEqual([[a.name], 1]);
  });
});

const notConnected = "いまの状態ではできません: 相手の PC とつながっていません";

function peerOf(p: PC) {
  const peer = p.service.status().peers[0];
  if (peer === undefined) throw new Error("相手がいない");
  return peer;
}

const shared = async (p: PC) => remote.shareTasks(await p.catalog.workspaces(), p.catalog.items, () => "idle");

// 相手の一覧を頼む。結果は done で待つ(先に失敗しても、拾い忘れにしない)。
function askTasks(p: PC, fingerprint = peerOf(p).fingerprint) {
  const done = p.service.tasks(fingerprint);
  done.catch(() => {});
  return { done };
}

const tasksChanged = (p: PC) => p.events.events().filter((e) => e.type === "RemoteTasksChanged");

const lines = (conn: FakeConn) => conn.sent.map((line) => JSON.parse(line) as { type: string });

describe("相手のタスクの一覧", () => {
  test("どちらからも相手の一覧が見え、80 万字近くは分かれて届いても元に戻る", async () => {
    const { a, b } = await connected();
    expect(peerOf(a).canListTasks).toBe(true);
    for (let i = 0; remote.formatTasks(await shared(b)).length < remote.maxBodyLength - 1000; i++) {
      // 件数の上限より先に文字数が届くように、エージェントを持たせる
      b.catalog.add(`${payload}${i} ${"あ".repeat(80)}`, 9);
    }
    a.catalog.add(`${payload} a`);

    expect(await askTasks(a).done).toEqual(await shared(b));
    expect(await askTasks(b).done).toEqual(await shared(a));
    const fromB = lines(lastLink().dialed).filter((m) => m.type === "response");
    expect(fromB).toHaveLength(40);
  });

  test("つながっていない相手は断る", async () => {
    const { a, b } = await connected();
    await fails(a.service.tasks(a.transport.fingerprint(net.identities[0])), notConnected);
    b.service.stop();
    await settle();
    await fails(a.service.tasks(b.transport.fingerprint(net.identities[1])), notConnected);
  });

  test.each([
    ["相手が切る", (_: PC, b: PC) => b.service.stop()],
    ["この PC をオフにする", (a: PC) => a.service.stop()],
  ])("%s と、進行中と順番待ちの頼みがすぐ終わる", async (_, cut) => {
    const { a, b } = await connected();
    b.catalog.gate = new Gate();
    const first = askTasks(a);
    const second = askTasks(a);
    await settle();
    cut(a, b);
    await fails(first.done, notConnected);
    await fails(second.done, notConnected);
    // 覚えた相手へのつなぎ直しのタイマーは、オフにして止める
    a.service.stop();
    b.service.stop();
    await settle();
    expect(clock.pending).toBe(0);
  });

  test("同じ相手の接続に置き換わると、古い接続の頼みは終わり、新しい接続で頼める", async () => {
    const { a, b } = await connected();
    b.catalog.gate = new Gate();
    const first = askTasks(a);
    const second = askTasks(a);
    await settle();
    await join(b, a, await issue(a));
    await fails(first.done, notConnected);
    await fails(second.done, notConnected);

    b.catalog.gate = undefined;
    b.catalog.add("b のタスク");
    expect(await askTasks(a).done).toEqual(await shared(b));
    a.service.stop();
    b.service.stop();
    await settle();
    expect(clock.pending).toBe(0);
  });

  test("変化は 1 通にまとめて、頼んできた相手にだけ知らせる", async () => {
    const { a, b } = await connected();
    // つながったときの分は数えない
    a.events.clear();
    b.events.clear();
    const task = b.catalog.add("b のタスク");
    b.service.publish({ type: "TaskChanged", task: task.id });
    await clock.advance(1000);
    expect(tasksChanged(a)).toEqual([]);

    await askTasks(a).done;
    b.service.publish({ type: "RemoteChanged" });
    await clock.advance(1000);
    expect(tasksChanged(a)).toEqual([]);

    const lead = task.members()[0];
    if (lead === undefined) throw new Error("リードがいない");
    const taskChanged = () => b.service.publish({ type: "TaskChanged", task: task.id });
    const listChanged = () => b.service.publish({ type: "TaskListChanged" });
    const statusChanged = () => b.service.publish({ type: "AgentStatusChanged", agent: lead.id, status: "working" });
    const changed = { type: "RemoteTasksChanged", peer: peerOf(a).fingerprint } as const;

    // どちらの出来事も、単独で 1 通になる
    taskChanged();
    await clock.advance(1000);
    expect(tasksChanged(a)).toEqual([changed]);
    statusChanged();
    await clock.advance(1000);
    expect(tasksChanged(a)).toEqual([changed, changed]);

    taskChanged();
    statusChanged();
    await clock.advance(1000);
    expect(tasksChanged(a)).toEqual([changed, changed, changed]);
    listChanged();
    await clock.advance(1000);
    expect(tasksChanged(a)).toEqual([changed, changed, changed, changed]);
    // b は一度も頼んでいないので、a の変化は届かない
    a.service.publish({ type: "TaskChanged", task: task.id });
    await clock.advance(1000);
    expect(tasksChanged(b)).toEqual([]);
  });

  test("一覧を頼んでいない相手には、changed を送らない", async () => {
    const a = pc("a");
    const b = pc("b");
    await join(b, a, await issue(a));
    const toB = lastLink().accepted;
    const c = pc("c");
    await join(c, a, await issue(a));
    const toC = lastLink().accepted;
    await askTasks(b).done;
    b.events.clear();
    c.events.clear();

    const task = a.catalog.add("a のタスク");
    a.service.publish({ type: "TaskChanged", task: task.id });
    await clock.advance(1000);
    expect(lines(toB).filter((m) => m.type === "changed")).toHaveLength(1);
    expect(lines(toC).filter((m) => m.type === "changed")).toEqual([]);
    expect(tasksChanged(b)).toHaveLength(1);
    expect(tasksChanged(c)).toEqual([]);
  });

  // 画面は相手の id が同じだと取り直さないので、接続ごとに知らせる
  describe("つながったことで、相手の一覧の取り直しを促す", () => {
    // 1 回だけ、相手の一覧が変わった知らせのあとに出ている
    function toldOnce(p: PC): void {
      expect(tasksChanged(p)).toEqual([{ type: "RemoteTasksChanged", peer: peerOf(p).fingerprint }]);
      expect(
        p.events
          .events()
          .slice(-2)
          .map((e) => e.type),
      ).toEqual(["RemoteChanged", "RemoteTasksChanged"]);
    }

    test("初めてつながったとき", async () => {
      const { a, b } = await connected();
      await settle();
      toldOnce(a);
      toldOnce(b);
    });

    test.each<[string, () => unknown]>([
      ["同じ相手の接続が置き換わったとき", () => {}],
      ["切れてつなぎ直したとき", () => lastLink().dialed.close()],
    ])("%s", async (_, cut) => {
      const { a, b } = await connected();
      cut();
      await settle();
      a.events.clear();
      b.events.clear();
      await join(b, a, await issue(a));
      await settle();
      toldOnce(a);
      toldOnce(b);
    });

    test("置き換えで負けた接続では出ない", async () => {
      const { a, b } = await connected();
      a.events.clear();
      b.events.clear();
      // 指紋の大きいほうが出した接続は残らない
      await join(a, b, await issue(b));
      await settle();
      expect(net.open).toBe(2);
      expect(tasksChanged(a)).toEqual([]);
      expect(tasksChanged(b)).toEqual([]);
    });
  });

  test("許可の前の request には、許可のあとも切れたあとも答えない", async () => {
    const a = pc("a");
    a.catalog.add(payload);
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send({ ...hello([1]), operations: ["tasks"] });
    await peer.send({ type: "request", id: 1, operation: "tasks" });
    expect(lines(peer.accepted).map((m) => m.type)).toEqual(["paired"]);
    await a.service.approve(requestOf(a).id);
    await settle();
    expect(lines(peer.accepted).map((m) => m.type)).toEqual(["paired", "hello"]);

    a.service.stop();
    await peer.send({ type: "request", id: 2, operation: "tasks" });
    await clock.advance(1000);
    expect(lines(peer.accepted).map((m) => m.type)).toEqual(["paired", "hello"]);
  });

  test("前の版の相手には 1 通も頼まない", async () => {
    const host = await rawHost(answer);
    const b = pc("b");
    await b.service.connect(host.address, host.code);
    expect(peerOf(b).canListTasks).toBe(false);
    const sent = lastLink().dialed.sent.length;
    await fails(b.service.tasks(peerOf(b).fingerprint), "いまの状態ではできません: 相手の tsumugi では使えません");
    expect(lastLink().dialed.sent).toHaveLength(sent);
  });
});

// 覚える、つなぎ直す、取り消すと合わせて、一覧を渡す相手
describe("一覧を渡すのは、覚えてつながっている相手だけ", () => {
  // 一覧の返事と、変化の知らせ
  const shares = (sent: readonly string[]) =>
    sent
      .map((line) => (JSON.parse(line) as { type: string }).type)
      .filter((type) => type === "response" || type === "changed");

  const request = { type: "request", id: 1, operation: "tasks" } as const;

  const taskChanged = (p: PC) => p.service.publish({ type: "TaskListChanged" });

  test.each(["出した側", "入れた側"] as const)(
    "%sを開き直して自動でつなぎ直したあとも、一覧が渡り、変化の知らせも届く",
    async (which) => {
      const first = await connected();
      let { a, b } = first;
      if (which === "出した側") a = await reopen(a);
      else b = await reopen(b);
      await clock.advance(1000);
      a.catalog.add("a のタスク");
      b.catalog.add("b のタスク");

      expect(await askTasks(a).done).toEqual(await shared(b));
      expect(await askTasks(b).done).toEqual(await shared(a));

      a.events.clear();
      b.events.clear();
      taskChanged(a);
      taskChanged(b);
      await clock.advance(1000);
      expect([tasksChanged(a).length, tasksChanged(b).length]).toEqual([1, 1]);
    },
  );

  test("許可を待つ相手と断った相手には、タスクが変わっても、何も渡さない", async () => {
    const a = pc("a");
    a.catalog.add(payload);
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send({ ...hello([1]), operations: ["tasks"] });
    await peer.send(request);
    taskChanged(a);
    await clock.advance(1000);

    a.service.reject(requestOf(a).id);
    await peer.send(request);
    taskChanged(a);
    await clock.advance(1000);

    expect(lines(peer.accepted).map((m) => m.type)).toEqual(["paired"]);
  });

  test("入れた側は、出した側の許可を待つ間に頼まれても、何も渡さない", async () => {
    const host = await rawHost((type) =>
      type === "pair" ? { type: "paired" } : type === "hello" ? request : undefined,
    );
    const b = pc("b");
    b.catalog.add(payload);
    const done = b.service.connect(host.address, host.code);
    done.catch(() => {});
    await settle();
    taskChanged(b);
    await clock.advance(1000);

    expect(lines(lastLink().dialed).map((m) => m.type)).toEqual(["pair", "hello"]);
  });

  // 入れた側の相手の保存を止めたまま、出した側が許可して一覧を頼む
  async function savingJoiner() {
    const a = pc("a");
    const b = pc("b");
    b.catalog.add("b のタスク");
    const { done } = await start(b, a, await issue(a));
    const save = new Gate();
    b.store.repository.saveGate = save;
    await a.service.approve(requestOf(a).id);
    await settle();
    const asked = askTasks(a);
    taskChanged(b);
    await clock.advance(1000);
    const conn = lastLink().dialed;
    return { a, b, done, save, asked, conn };
  }

  test("入れた側は、相手を覚え終わってから、待たせた頼みに答える", async () => {
    const w = await savingJoiner();
    expect(shares(w.conn.sent)).toEqual([]);

    w.save.open();
    await w.done;
    expect(await w.asked.done).toEqual(await shared(w.b));
  });

  test("覚え終わる前に相手が待ちきれずに頼み直したら、あとの頼みに答える", async () => {
    const w = await savingJoiner();
    const first = fails(w.asked.done, "いまの状態ではできません: 相手の PC から返事がありません");
    await clock.advance(30_000);
    await first;
    const again = askTasks(w.a);
    await settle();

    w.save.open();
    await w.done;
    expect(await again.done).toEqual(await shared(w.b));
  });

  test("入れた側で相手を保存できなければ、待たせた頼みに何も渡さない", async () => {
    const w = await savingJoiner();
    w.b.store.repository.failPeer = true;
    w.save.open();

    await expect(w.done).rejects.toThrow("保存できなかった");
    await fails(w.asked.done, notConnected);
    expect(shares(w.conn.sent)).toEqual([]);
  });

  // a が答える側。どれも a の接続を終わらせる
  const cuts: [string, (a: PC, b: PC) => unknown][] = [
    ["取り消し", (a) => a.service.revoke(peerOf(a).fingerprint)],
    ["オフ", (a) => a.service.stop()],
    ["再作成", (a) => a.service.renewKey()],
    ["切断", () => lastLink().dialed.close()],
    ["相手からの revoked", (_, b) => b.service.revoke(peerOf(b).fingerprint)],
  ];

  test.each(cuts)("一覧を作っている途中に%sがあると、返事も知らせも送らない", async (_, cut) => {
    const { a, b } = await connected();
    const conn = lastLink().accepted;
    const gate = new Gate();
    a.catalog.gate = gate;
    askTasks(b);
    await settle();
    void cut(a, b);
    // 取り消しとオフは、呼んだ区間で止まる。切断と revoked は、届くのを待つ
    await settle();
    gate.open();
    taskChanged(a);
    await clock.advance(1000);

    expect(shares(conn.sent)).toEqual([]);
    expect(conn.late).toEqual([]);
  });

  test.each(cuts)("知らせを送るまでの間に%sがあると、知らせを送らない", async (_, cut) => {
    const { a, b } = await connected();
    const conn = lastLink().accepted;
    await askTasks(b).done;
    taskChanged(a);
    void cut(a, b);
    await settle();
    taskChanged(a);
    await clock.advance(1000);

    expect(shares(conn.sent)).toEqual(["response"]);
  });

  test("取り消した相手が同じ鍵でつなぎ直してきても、何も渡さない", async () => {
    const { a, b } = await connected();
    a.catalog.add(payload);
    b.service.stop();
    await settle();
    const identity = b.store.repository.identity;
    if (identity === undefined) throw new Error("鍵が無い");
    const comeBack = async () => {
      const transport = new FakeTransport(net, "raw");
      const conn = await transport.dial(identity, a.address, new AbortController().signal);
      const received: string[] = [];
      conn.start((line) => received.push(line));
      conn.send(JSON.stringify({ ...hello([1]), operations: ["tasks"] }));
      conn.send(JSON.stringify(request));
      await settle();
      return received;
    };
    // 取り消す前は渡る
    expect(shares(await comeBack())).toEqual(["response"]);

    await a.service.revoke(peerOf(a).fingerprint);
    // 別の覚えた相手がいて、待ち受けは開いたまま
    const c = pc("c");
    await join(c, a, await issue(a));
    const received = await comeBack();
    taskChanged(a);
    await clock.advance(1000);

    expect(received).toEqual([]);
  });
});

describe("アドレスの変更", () => {
  const notChangeable = "いまの状態ではできません: この相手のアドレスは変更できません";
  const notSaved = "いまの状態ではできません: アドレスを保存できませんでした。もう一度試してください";
  const change = (p: PC, other: PC, to = other.address) => p.service.changeAddress(fingerprintOf(other), to);
  const addresses = (p: PC) => p.service.status().peers.map((peer) => peer.address);

  // b がコードを入れた 2 台で、相手のアドレスが a から a2 に変わる。b は a につなぎに行き続ける
  async function relocated() {
    const { a, b } = await connected();
    const a2 = await reopen(a, a.name, "a2");
    return { a, b, a2 };
  }

  test("届かないアドレスを正しく直すと、時計を進めなくても、コードも許可もなしでつながる", async () => {
    const { a, b, a2 } = await relocated();
    expect([online(b), addresses(b)]).toEqual([[], [a.address]]);
    await change(b, a2);
    await settle();
    expectJoined(a2, b);
    expect(addresses(b)).toEqual([a2.address]);
    // この PC がコードを出して許しただけの相手には、アドレスが無い
    expect(addresses(a2)).toEqual([undefined]);
  });

  test("相手が止まっていても保存でき、起きたらつながる。開き直しても新しいアドレスのまま", async () => {
    const { a, b: before } = await connected();
    await stopped(a);
    await change(before, a, remote.newAddress("a2"));
    const b = await reopen(before);
    expect([online(b), addresses(b)]).toEqual([[], ["a2"]]);
    const a2 = pc("a2", a.name, { store: a.store });
    await clock.advance(60_000);
    expectJoined(a2, b);
  });

  test("直した先で別の PC が応答したら、1 行も送らずに文を出し、もう一度直すと消えてつながる", async () => {
    const { b, a2 } = await relocated();
    const impostor = new FakeTransport(net, "x");
    await impostor.listen(impostor.createIdentity(), () => {});
    await change(b, a2, remote.newAddress("x"));
    await settle();
    expect(lastLink().dialed.sent).toEqual([]);
    expect(lastLink().dialed.isClosed).toBe(true);
    expect(problems(b)).toEqual([moved]);

    const gate = new Gate();
    b.transport.dialGate = gate;
    await change(b, a2);
    // つながる前に、前の文は消える
    expect(problems(b)).toEqual([undefined]);
    gate.open();
    await settle();
    expectJoined(a2, b);
  });

  test.each(["dial の途中", "hello の返事待ち", "60 秒の待ちの途中"] as const)(
    "前のアドレスへの%sで直すと、すぐ新しいほうへ行き、タイマーを残さない",
    async (when) => {
      const { a, b, a2 } = await relocated();
      switch (when) {
        case "dial の途中":
          b.transport.dialGate = new Gate();
          await clock.advance(1000);
          b.transport.dialGate = undefined;
          break;
        case "hello の返事待ち":
          await serve(a.store.repository.identity!, "a", () => undefined);
          await clock.advance(1000);
          expect(lastLink().dialed.isClosed).toBe(false);
          break;
        case "60 秒の待ちの途中":
          await clock.advance(5 * 60_000);
          break;
        default:
          when satisfies never;
      }
      await change(b, a2);
      await settle();
      expectJoined(a2, b);
      expect(net.open).toBe(2);
      await stopped(a2, b);
      expect(clock.pending).toBe(0);
    },
  );

  test("つながっている間に直しても切れず、次に切れたあと新しいアドレスへ行く", async () => {
    const { a, b } = await connected();
    const links = net.links.length;
    const changed = () => b.events.events().filter((e) => e.type === "RemoteChanged").length;
    const before = changed();
    await change(b, a, remote.newAddress("a2"));
    expect([addresses(b), changed()]).toEqual([[remote.newAddress("a2")], before + 1]);
    await settle();
    expect([online(b), net.open, net.links.length]).toEqual([[a.name], 2, links]);
    const a2 = await reopen(a, a.name, "a2");
    await clock.advance(60_000);
    expectJoined(a2, b);
  });

  test("両方の役を持つ相手を直しても、待ち受けが残る", async () => {
    const { a, b } = await bothRoles();
    await stopped(a);
    await change(b, a, remote.newAddress("x"));
    await settle();
    expect(roles(b)).toEqual(["出したと入れた"]);
    a.service.start();
    await settle();
    expect([online(a), online(b)]).toEqual([[b.name], [a.name]]);
  });

  test("手でコードを入れている途中に直すと、その間は自動でつなぎに行かず、終わると新しいアドレスへ行く", async () => {
    const { a, b, a2 } = await relocated();
    const code = await issue(a2);
    b.transport.dialGate = new Gate();
    const failed = fails(b.service.connect(a.address, code), unreachable);
    await settle();
    b.transport.dialGate = undefined;
    const dials = b.transport.dials;
    await change(b, a2);
    await clock.advance(9999);
    expect([b.transport.dials, online(b)]).toEqual([dials, []]);
    await clock.advance(1);
    await failed;
    await settle();
    expectJoined(a2, b);
  });

  test("保存している間に取り消すと、記録を残さず、つながず、投げる", async () => {
    const { b, a2 } = await relocated();
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    const changed = fails(change(b, a2), gone);
    await settle();
    const links = net.links.length;
    const revoked = revoke(b, a2);
    gate.open();
    await Promise.all([changed, revoked]);
    await clock.advance(10 * 60_000);
    expect([names(b), records(b), net.links.length]).toEqual([[], 0, links]);
  });

  test("保存の順を待つ間に取り消すと、書かずに断る", async () => {
    const { b, a2 } = await relocated();
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    const saves = b.store.repository.peerSaves;
    const first = fails(change(b, a2), gone);
    await settle();
    // 1 つ目の保存の後ろに並ぶ
    const second = fails(change(b, a2), notChangeable);
    await settle();
    const revoked = revoke(b, a2);
    gate.open();
    await Promise.all([first, second, revoked]);
    expect([b.store.repository.peerSaves, records(b)]).toEqual([saves + 1, 0]);
  });

  test("保存を待つ間にオフにすると投げ、何も残らない", async () => {
    const { b, a2 } = await relocated();
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    const changed = fails(change(b, a2), off);
    await settle();
    b.service.stop();
    gate.open();
    await changed;
    await stopped(a2, b);
    expect(b.service.status()).toEqual(idle);
    expect([b.store.lock.held, net.open, net.listeners.size, clock.pending]).toEqual([false, 0, 0, 0]);
  });

  test("保存を待つ間にオフにし、そのあと保存に失敗しても、オフの文で投げる", async () => {
    const { b, a2 } = await relocated();
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    b.store.repository.failPeer = true;
    const changed = fails(change(b, a2), off);
    await settle();
    b.service.stop();
    gate.open();
    await changed;
  });

  test("保存に失敗し、その間に取り消していれば、取り消しの理由で投げる", async () => {
    const { b, a2 } = await relocated();
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    b.store.repository.failPeer = true;
    const changed = fails(change(b, a2), gone);
    await settle();
    const revoked = revoke(b, a2);
    gate.open();
    await Promise.all([changed, revoked]);
    expect([names(b), records(b)]).toEqual([[], 0]);
  });

  test.each([
    ["書けない", new Error("peers.json を書けません: ENOSPC")],
    ["置き場所が断る", new ConflictError("identity.json がありません")],
  ])("%sときは決まった文で投げ、前のアドレスのままつなぎ直しを続け、もう一度で通る", async (_, error) => {
    const { a, b, a2 } = await relocated();
    const save = spyOn(b.store.repository, "savePeer").mockRejectedValue(error);
    await fails(change(b, a2), notSaved);
    expect(addresses(b)).toEqual([a.address]);
    const dials = b.transport.dials;
    await clock.advance(60_000);
    expect(b.transport.dials).toBeGreaterThan(dials);
    save.mockRestore();
    await change(b, a2);
    await settle();
    expectJoined(a2, b);
  });

  test.each<[string, () => Promise<{ p: PC; other: PC }>, string]>([
    [
      "コードを出しただけの相手",
      async () => {
        const { a, b } = await connected();
        return { p: a, other: b };
      },
      notChangeable,
    ],
    [
      "覚えていない相手",
      async () => {
        const { b } = await connected();
        const c = pc("c");
        await issue(c);
        return { p: b, other: c };
      },
      notChangeable,
    ],
    [
      "消せずに残った相手",
      async () => {
        const { a, b } = await connected();
        b.store.repository.failRemove = true;
        await fails(revoke(b, a), notRemovedError);
        expect(addresses(b)).toEqual([undefined]);
        return { p: b, other: a };
      },
      notChangeable,
    ],
    [
      "オフのとき",
      async () => {
        const { a, b } = await connected();
        b.service.stop();
        return { p: b, other: a };
      },
      off,
    ],
    [
      "使えないとき",
      async () => {
        const { a, b } = await connected();
        b.service.stop();
        b.store.lock.busy = true;
        b.service.start();
        return { p: b, other: a };
      },
      `いまの状態ではできません: ${blockedByOther}`,
    ],
  ])("%sは断り、保存しない", async (_, setup, message) => {
    const { p, other } = await setup();
    await settle();
    const saves = p.store.repository.peerSaves;
    await fails(change(p, other, remote.newAddress("x")), message);
    expect(p.store.repository.peerSaves).toBe(saves);
  });
});

const both: readonly remote.Operation[] = ["tasks", "timeline"];

async function pair(operationsA = both, operationsB = both) {
  const a = pc("a", "a の名前", { operations: operationsA });
  const b = pc("b", "b の名前", { operations: operationsB });
  await join(b, a, await issue(a));
  return { a, b };
}

// p に会話を持つエージェントを 1 体足す
function member(p: PC, text = payload) {
  const id = p.catalog.add("タスク").members()[0]?.id;
  if (id === undefined) throw new Error("リードがいない");
  p.catalog.say(id, text);
  return id;
}

function askTimeline(p: PC, agent: { toString(): string }, fingerprint = peerOf(p).fingerprint) {
  const done = p.service.timeline(fingerprint, agent.toString());
  done.catch(() => {});
  return { done };
}

const said = (p: PC, id: agent.ID, text = "続き") => {
  p.catalog.say(id, text);
  p.service.publish({ type: "AgentEventAppended", agent: id, event: { kind: "cleared", at: new Date(0) } });
};

const timelineChanged = (p: PC) => p.events.events().filter((e) => e.type === "RemoteTimelineChanged");

const messages = (sent: readonly string[]) => sent.map((line) => JSON.parse(line) as remote.Message);

// 会話を扱わない版の操作
const tasksOnly: readonly remote.Operation[] = ["tasks"];

describe("相手の会話", () => {
  test("この版の hello の操作は tasks と timeline と send", async () => {
    await connected();
    const hello = messages(lastLink().dialed.sent).find((m) => m.type === "hello");
    expect(hello).toMatchObject({ operations: ["tasks", "timeline", "send"] });
  });

  test("会話が届き、大きい会話は分かれて届いてもつながる", async () => {
    const { a, b } = await pair();
    expect(peerOf(a).canReadTimeline).toBe(true);
    const id = member(b);
    for (let i = 0; i < 9; i++) b.catalog.say(id, `${i}${"あ".repeat(19_000)}`);
    const got = await askTimeline(a, id).done;
    expect(got).toEqual(remote.shareTimeline(await b.catalog.timeline(id)));
    // 答える b はつなぎに行った端
    expect(messages(lastLink().dialed.sent).filter((m) => m.type === "response").length).toBeGreaterThan(5);
  });

  test("つながっていない相手は断り、canReadTimeline は false", async () => {
    const { a, b } = await pair();
    const fingerprint = peerOf(a).fingerprint;
    b.service.stop();
    await settle();
    expect(peerOf(a).canReadTimeline).toBe(false);
    await fails(a.service.timeline(fingerprint, "x"), notConnected);
  });

  test.each<[string, readonly remote.Operation[], readonly remote.Operation[]]>([
    ["相手", both, tasksOnly],
    ["自分", tasksOnly, both],
  ])("%sの操作に timeline が無ければ、1 通も頼まない", async (_, own, theirs) => {
    const { a, b } = await pair(own, theirs);
    const id = member(b);
    expect(peerOf(a).canReadTimeline).toBe(false);
    const sent = lastLink().dialed.sent.length + lastLink().accepted.sent.length;
    await fails(askTimeline(a, id).done, "いまの状態ではできません: 相手の tsumugi では使えません");
    expect(lastLink().dialed.sent.length + lastLink().accepted.sent.length).toBe(sent);
  });

  test("timeline を扱わないと、頼まれても unsupported だけで記録を読まず、会話が増えても知らせない", async () => {
    const a = pc("a", "a の名前", { operations: tasksOnly });
    const id = member(a);
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send({ ...hello([1]), operations: ["tasks", "timeline"] });
    await a.service.approve(requestOf(a).id);
    await settle();
    const before = peer.accepted.sent.length;
    await peer.send({ type: "request", id: 1, operation: "timeline", agent: id.toString() });
    said(a, id);
    await clock.advance(5000);
    const after = messages(peer.accepted.sent.slice(before)).filter((m) => m.type !== "ping");
    expect(after).toEqual([{ type: "refused", id: 1, reason: "unsupported" }]);
    expect(a.catalog.timelineReads).toBe(0);
    expect(peer.accepted.sent.join("")).not.toContain(payload);
  });

  test("変化は、最後に読んだ 1 体の分だけを知らせる", async () => {
    const { a, b } = await pair();
    const first = member(b);
    const second = member(b);
    await askTimeline(a, first).done;
    a.events.clear();
    said(b, second);
    await clock.advance(1000);
    expect(timelineChanged(a)).toEqual([]);
    said(b, first);
    said(b, first);
    await clock.advance(1000);
    expect(timelineChanged(a)).toEqual([
      { type: "RemoteTimelineChanged", peer: peerOf(a).fingerprint, agent: first.toString() },
    ]);
  });

  test.each<[string, () => unknown]>([
    ["同じ相手の接続が置き換わったとき", () => {}],
    ["切れてつなぎ直したとき", () => lastLink().dialed.close()],
  ])("%sは、最後に読んでいた 1 体の取り直しを促す", async (_, cut) => {
    const { a, b } = await pair();
    const id = member(b);
    await askTimeline(a, id).done;
    cut();
    await settle();
    a.events.clear();
    b.events.clear();
    await join(b, a, await issue(a));
    await settle();
    expect(timelineChanged(a)).toEqual([
      { type: "RemoteTimelineChanged", peer: peerOf(a).fingerprint, agent: id.toString() },
    ]);
    expect(timelineChanged(b)).toEqual([]);
  });

  test.each<[string, (a: PC) => unknown]>([
    ["取り消した", (a) => a.service.revoke(peerOf(a).fingerprint)],
    ["再作成した", (a) => a.service.renewKey()],
    [
      "オフにした",
      (a) => {
        a.service.stop();
        a.service.start();
      },
    ],
  ])("%sあとは、前に読んでいた会話の取り直しを促さない", async (_, forget) => {
    const { a, b } = await pair();
    const id = member(b);
    await askTimeline(a, id).done;
    await forget(a);
    await settle();
    a.events.clear();
    await join(b, a, await issue(a));
    await settle();
    expect(timelineChanged(a)).toEqual([]);
  });

  test("この PC の操作に timeline が無ければ、頼んだあとのつなぎ直しでも取り直しを促さない", async () => {
    const { a, b } = await pair(tasksOnly, both);
    const id = member(b);
    await fails(askTimeline(a, id).done, "いまの状態ではできません: 相手の tsumugi では使えません");
    lastLink().dialed.close();
    await settle();
    a.events.clear();
    await join(b, a, await issue(a));
    await settle();
    expect(timelineChanged(a)).toEqual([]);
  });

  test.each(["", "a".repeat(129)])("エージェントの ID が %p なら、相手に送らずに断る", async (id) => {
    const { a } = await pair();
    const sent = lastLink().accepted.sent.length;
    const e = await askTimeline(a, id).done.catch((err: unknown) => err);
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as Error).message).toBe("入力が正しくありません: エージェントの ID が正しくありません");
    expect(lastLink().accepted.sent).toHaveLength(sent);
  });

  // 会話の返事と、会話の変化の知らせ
  const shares = (sent: readonly string[]) =>
    messages(sent)
      .map((m) => m.type)
      .filter((type) => type === "response" || type === "changed");

  const requestTimeline = (id: { toString(): string }) => ({
    type: "request",
    id: 1,
    operation: "timeline",
    agent: id.toString(),
  });

  test("許可の前の頼みには、許可のあとも切れたあとも答えない", async () => {
    const a = pc("a", "a の名前", { operations: both });
    const id = member(a);
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send({ ...hello([1]), operations: ["tasks", "timeline"] });
    await peer.send(requestTimeline(id));
    said(a, id);
    await clock.advance(1000);
    await a.service.approve(requestOf(a).id);
    await settle();
    said(a, id);
    await clock.advance(1000);
    a.service.stop();
    await peer.send(requestTimeline(id));
    said(a, id);
    await clock.advance(1000);
    expect(shares(peer.accepted.sent)).toEqual([]);
    expect(a.catalog.timelineReads).toBe(0);
  });

  // a が答える側。どれも a の接続を終わらせる
  const cuts: [string, (a: PC, b: PC) => unknown][] = [
    ["取り消し", (a) => a.service.revoke(peerOf(a).fingerprint)],
    ["オフ", (a) => a.service.stop()],
    ["再作成", (a) => a.service.renewKey()],
    ["切断", () => lastLink().dialed.close()],
    ["相手からの revoked", (_, b) => b.service.revoke(peerOf(b).fingerprint)],
  ];

  test.each(cuts)("会話を読んでいる途中に%sがあると、返事も知らせも送らない", async (_, cut) => {
    const { a, b } = await pair();
    const id = member(a);
    const conn = lastLink().accepted;
    const gate = new Gate();
    a.catalog.timelineGate = gate;
    askTimeline(b, id);
    await settle();
    expect(a.catalog.timelineReads).toBe(1);
    said(a, id);
    void cut(a, b);
    await settle();
    gate.open();
    said(a, id);
    await clock.advance(1000);
    expect(shares(conn.sent)).toEqual([]);
    expect(conn.late).toEqual([]);
  });

  test.each(cuts)("知らせを送るまでの間に%sがあると、知らせを送らない", async (_, cut) => {
    const { a, b } = await pair();
    const id = member(a);
    const conn = lastLink().accepted;
    await askTimeline(b, id).done;
    said(a, id);
    void cut(a, b);
    await settle();
    said(a, id);
    await clock.advance(1000);
    expect(shares(conn.sent)).toEqual(["response"]);
    expect(conn.late).toEqual([]);
  });

  test("切れると、待っている会話の頼みもすぐ終わり、タイマーが残らない", async () => {
    const { a, b } = await pair();
    const id = member(b);
    b.catalog.timelineGate = new Gate();
    const first = askTimeline(a, id);
    const second = askTimeline(a, id);
    await settle();
    a.service.stop();
    b.service.stop();
    await fails(first.done, notConnected);
    await fails(second.done, notConnected);
    await settle();
    expect(clock.pending).toBe(0);
  });
});

// 受ける側に届く通数の上限(infra/remotelink の 10 秒に 1,000 通)に届かないこと
describe("一番忙しいときの通数", () => {
  const windowMs = 10_000;

  // 届いた時刻の並びから、10 秒の区切りに届いた一番多い数
  function busiest(times: readonly number[]): number {
    let most = 0;
    let from = 0;
    for (const [i, at] of times.entries()) {
      while (at - (times[from] ?? at) >= windowMs) from++;
      most = Math.max(most, i - from + 1);
    }
    return most;
  }

  // 2 台が、80 万字の一覧と会話を、互いに休まず頼み、両方が変わり続ける
  async function flood() {
    const { a, b } = await pair();
    const ids = new Map<PC, agent.ID>();
    for (const p of [a, b]) {
      const id = member(p, "");
      ids.set(p, id);
      // 制御文字は JSON で 6 倍になる。古い項目を省いて 80 万字近くになる
      for (let i = 0; i < 200; i++) p.catalog.say(id, "\u0001".repeat(999));
      for (let i = 0; remote.formatTasks(await shared(p)).length < remote.maxBodyLength - 1000; i++) {
        p.catalog.add(`${i} ${"あ".repeat(80)}`, 9);
      }
      expect(remote.split(remote.formatTimeline(remote.shareTimeline(await p.catalog.timeline(id))))).toHaveLength(40);
      expect(remote.split(remote.formatTasks(await shared(p)))).toHaveLength(40);
    }
    const link = lastLink();
    const ends = new Map<PC, FakeConn>([
      [a, link.accepted],
      [b, link.dialed],
    ]);
    const arrivals = new Map<PC, number[]>();
    let stalled = false;
    let running = true;
    for (const p of [a, b]) {
      const conn = ends.get(p)!;
      const times: number[] = [];
      arrivals.set(p, times);
      const deliver = conn.deliver.bind(conn);
      conn.deliver = (line) => {
        if (!(stalled && p === b)) times.push(clock.now().getTime());
        deliver(line);
      };
      // 知らせを送ったら、すぐ次の変化を起こす(一番短い間隔で知らせが出る)
      const send = conn.send.bind(conn);
      conn.send = (line) => {
        send(line);
        const m = JSON.parse(line) as remote.Message;
        if (m.type !== "changed" || !running) return;
        queueMicrotask(() => {
          if (m.operation === "tasks") p.service.publish({ type: "TaskListChanged" });
          else said(p, ids.get(p)!, "");
        });
      };
    }
    const loop = async (ask: () => Promise<unknown>) => {
      while (running) await ask().catch(() => {});
    };
    const loops = (
      [
        [a, b],
        [b, a],
      ] as const
    ).flatMap(([from, to]) => [
      loop(() => from.service.tasks(peerOf(from).fingerprint)),
      loop(() => from.service.timeline(peerOf(from).fingerprint, ids.get(to)!.toString())),
    ]);
    // 会話の頼みは一覧の次なので、届くまで進めてから、最初の変化を起こす
    await clock.advance(1000);
    for (const p of [a, b]) {
      p.service.publish({ type: "TaskListChanged" });
      said(p, ids.get(p)!, "");
    }
    // 一覧と会話の両方の知らせが届き続けていることも見る
    const changes = (p: PC) => {
      const other = p === a ? link.dialed : link.accepted;
      const sent = messages(other.sent).filter((m) => m.type === "changed");
      return ["tasks", "timeline"].map((o) => sent.filter((m) => m.operation === o).length);
    };
    return {
      a,
      b,
      arrivals,
      changes,
      stall: () => {
        stalled = true;
        ends.get(b)!.hold();
      },
      resume: () => {
        stalled = false;
        ends.get(b)!.release();
      },
      async stop() {
        running = false;
        a.service.stop();
        b.service.stop();
        await Promise.all(loops);
      },
    };
  }

  test("ふだんは 1,000 通に届かない", async () => {
    const f = await flood();
    await clock.advance(30_000);
    const counts = [f.a, f.b].map((p) => busiest(f.arrivals.get(p)!));
    for (const p of [f.a, f.b]) expect([online(p).length, busiest(f.arrivals.get(p)!) < 1000]).toEqual([1, true]);
    // 返事と知らせが流れ続けたことも確かめる
    expect(Math.min(...counts)).toBeGreaterThan(500);
    for (const p of [f.a, f.b]) expect(Math.min(...f.changes(p))).toBeGreaterThanOrEqual(25);
    await f.stop();
  }, 120_000);

  test("44 秒止まって、たまった分が一度に届いても 1,000 通に届かない", async () => {
    const f = await flood();
    await clock.advance(15_000);
    f.stall();
    await clock.advance(44_000);
    const times = f.arrivals.get(f.b)!;
    const before = times.length;
    f.resume();
    await clock.advance(20_000);
    const count = busiest(times.slice(before));
    expect(online(f.b)).toHaveLength(1);
    expect(count).toBeLessThan(1000);
    expect(count).toBeGreaterThan(700);
    expect(Math.min(...f.changes(f.b))).toBeGreaterThanOrEqual(60);
    await f.stop();
  }, 120_000);
});

describe("鍵の再作成", () => {
  const renewed = "いまの状態ではできません: 鍵を再作成したので、中断しました";
  const noKey = "いまの状態ではできません: この PC の鍵はまだありません";
  const renewFailed = "いまの状態ではできません: 鍵を再作成できませんでした。もう一度試してください";
  const usedByOther = `いまの状態ではできません: ${blockedByOther}`;
  const canRenew = (p: PC) => p.service.status().canRenewKey;
  const held = (p: PC) => p.store.lock.held;

  // 鍵はあるが、コードも待ち受けも無い状態
  async function keyOnly(host = "a"): Promise<PC> {
    const p = pc(host);
    await issue(p);
    await clock.advance(remote.codeLifetimeMs);
    return p;
  }

  // 消す途中で止める
  async function clearing(p: PC) {
    const gate = new Gate();
    p.store.repository.clearGate = gate;
    const done = p.service.renewKey();
    done.catch(() => {});
    await settle();
    return { done, gate };
  }

  // 消えて、何も残っていない
  function expectCleared(p: PC) {
    expect(p.service.status()).toEqual(idle);
    expect([p.store.repository.identity, records(p)]).toEqual([undefined, 0]);
  }

  test("次に作るコードの指紋が変わり、押しただけでは鍵ができない", async () => {
    const a = pc("a");
    const first = await issue(a);
    expect(canRenew(a)).toBe(true);
    await a.service.renewKey();
    expectCleared(a);
    expect([net.identities.length, net.listeners.size, clock.pending, held(a)]).toEqual([1, 0, 0, true]);

    const second = await issue(a);
    expect(second.fingerprint).not.toBe(first.fingerprint);
    await fails(pc("b").service.connect(a.address, first), mismatched);
  });

  test.each(["出した側", "入れた側"] as const)("%sが再作成すると、前の相手とは自動ではつながらない", async (which) => {
    const { a, b } = await connected();
    const dials = b.transport.dials;
    await (which === "出した側" ? a : b).service.renewKey();
    // 消える前の記録で、待ち受けを残したり、つなぎに行ったりしない
    expect([net.listeners.size, b.transport.dials]).toEqual([0, dials]);
    await settle();
    await apartAfterReopen(a, b);
  });

  test("接続中の相手の記録は消え、切断中の相手には残り、コードを入れた側には理由が出る", async () => {
    const { a, b } = await connected();
    const c = pc("c");
    await join(c, a, await issue(a));
    await stopped(c);
    const end = net.links[0].accepted;
    await a.service.renewKey();
    await settle();
    expect([end.sent.at(-1), end.finished]).toEqual([JSON.stringify({ type: "revoked" }), true]);
    expect([names(a), names(b), records(b), records(c)]).toEqual([[], [], 0, 1]);

    await issue(a);
    c.service.start();
    await clock.advance(1000);
    expect(problems(c)).toEqual([moved]);
  });

  test("新しいコードと許可でつなぎ直せ、相手の一覧に古い行と新しい行が並ぶ", async () => {
    const { a, b } = await connected();
    await stopped(b);
    await a.service.renewKey();
    b.service.start();
    await settle();
    await join(b, a, await issue(a));
    await clock.advance(60_000);
    expect(states(b)).toEqual([
      [a.name, false, moved],
      [a.name, true, undefined],
    ]);
    expect(online(a)).toEqual([b.name]);
  });

  test("読めない記録から、使えるようになる", async () => {
    const a = pc("a", "a", { started: false });
    a.store.repository.identity = a.transport.createIdentity();
    a.store.repository.failLoad = true;
    a.service.start();
    await settle();
    expect(a.service.status()).toEqual({ ...idle, blocked: unreadable, canRenewKey: true });
    await a.service.renewKey();
    expectCleared(a);
    await issue(a);
    expect(net.identities).toHaveLength(2);
  });

  test("鍵ができたときと消したときに、知らせる", async () => {
    const code = await issue(pc("c"));
    const b = pc("b");
    await settle();
    const before = b.events.events().length;
    await expect(b.service.connect(remote.newAddress("nowhere"), code)).rejects.toThrow("相手の PC に届きません");
    expect([canRenew(b), b.events.events().length]).toEqual([true, before + 1]);
    await b.service.renewKey();
    expect([canRenew(b), b.events.events().length]).toEqual([false, before + 2]);
  });

  test("鍵ができたあと待ち受けに失敗しても、知らせる", async () => {
    const a = pc("a");
    await settle();
    a.transport.busy = true;
    await expect(a.service.issueCode()).rejects.toThrow(busyPort);
    expect([canRenew(a), a.events.events()]).toEqual([true, [{ type: "RemoteChanged" }]]);
  });

  test("許可を待つ要求があるときに押すと、要求も相手の接続も残らない", async () => {
    const a = await keyOnly();
    const b = pc("b");
    const { done } = await start(b, a, await issue(a));
    const { id } = requestOf(a);
    await a.service.renewKey();
    await fails(done, notApproved);
    await fails(a.service.approve(id), gone);
    expectCleared(a);
    expect([records(b), net.open, net.listeners.size]).toEqual([0, 0, 0]);
  });

  test("許可の保存中に押すと、許可は中断になり、記録は残らない", async () => {
    const a = pc("a");
    const b = pc("b");
    const { done } = await start(b, a, await issue(a));
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const approved = a.service.approve(requestOf(a).id);
    approved.catch(() => {});
    await settle();
    const renewing = a.service.renewKey();
    await settle();
    gate.open();
    await renewing;
    await fails(approved, renewed);
    await fails(done, notApproved);
    await settle();
    expectCleared(a);
    expect([records(b), net.open, net.listeners.size]).toEqual([0, 0, 0]);
  });

  test.each([
    ["取り消せる", false],
    ["取り消しても返る", true],
  ])("手の接続の dial 中(%s)に押すと、中断になる", async (_, ignoreAbort) => {
    const a = pc("a");
    const code = await issue(a);
    const b = await keyOnly("b");
    const gate = new Gate();
    b.transport.dialGate = gate;
    b.transport.ignoreAbort = ignoreAbort;
    const { done } = await start(b, a, code);
    await b.service.renewKey();
    gate.open();
    await fails(done, renewed);
    await settle();
    expectCleared(b);
    expect([a.service.status().request, net.open]).toEqual([undefined, 0]);
  });

  test("相手の許可を待つ間に押すと、中断になる", async () => {
    const a = pc("a");
    const b = pc("b");
    const { done } = await start(b, a, await issue(a));
    await b.service.renewKey();
    await fails(done, renewed);
    await settle();
    expectCleared(b);
    expect([a.service.status().request, records(a), net.open]).toEqual([undefined, 0, 0]);
  });

  test("入れた側が相手を保存している間に押すと、中断になり、両側に残らない", async () => {
    const a = pc("a");
    const b = pc("b");
    const { done } = await start(b, a, await issue(a));
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    await a.service.approve(requestOf(a).id);
    await settle();
    const renewing = b.service.renewKey();
    await settle();
    gate.open();
    await renewing;
    await fails(done, renewed);
    await settle();
    expectCleared(b);
    expect([records(a), net.open]).toEqual([0, 0]);
  });

  test("つなぎ直しが相手の返事を待つ間に押すと、タイマーも接続も残らない", async () => {
    const { a, b } = await connected();
    a.service.stop();
    a.service.start();
    await settle();
    net.holdNew = true;
    const dials = b.transport.dials;
    await clock.advance(1000);
    expect([b.transport.dials, net.open]).toEqual([dials + 1, 2]);
    await b.service.renewKey();
    await settle();
    expect([clock.pending, net.open]).toEqual([0, 0]);
    b.service.stop();
    await b.service.settled();
    expect(clock.pending).toBe(0);
  });

  test("読み込みの途中の手の接続は、あとから押した再作成で中断になり、鍵を作らない", async () => {
    const code = await issue(pc("c"));
    const b = pc("b", "b", { started: false });
    b.store.repository.identity = b.transport.createIdentity();
    const gate = new Gate();
    b.store.repository.loadGate = gate;
    b.service.start();
    const done = b.service.connect(remote.newAddress("c"), code);
    done.catch(() => {});
    const renewing = b.service.renewKey();
    gate.open();
    await renewing;
    await fails(done, renewed);
    await settle();
    expect(b.store.repository.identity).toBeUndefined();
    expect([canRenew(b), b.transport.dials]).toEqual([false, 0]);
  });

  test("待ち受けを始める途中に押すと、コードの作成は中断になる", async () => {
    const a = await keyOnly();
    const gate = new Gate();
    a.transport.listenGate = gate;
    const issued = a.service.issueCode();
    issued.catch(() => {});
    await settle();
    await a.service.renewKey();
    gate.open();
    await fails(issued, renewed);
    await settle();
    expectCleared(a);
    expect([net.listeners.size, clock.pending]).toEqual([0, 0]);
  });

  test("タスクの一覧を頼んでいる途中に押すと、その頼みは終わる", async () => {
    const { a, b } = await connected();
    b.catalog.gate = new Gate();
    const { done } = askTasks(a);
    await settle();
    await a.service.renewKey();
    await fails(done, notConnected);
    b.catalog.gate.open();
    await settle();
    expectCleared(a);
    expect([net.open, net.listeners.size]).toEqual([0, 0]);
  });

  test("消している間にオフにすると、読み直さず、錠を外す", async () => {
    const a = await keyOnly();
    const { done, gate } = await clearing(a);
    const attempts = a.store.lock.attempts;
    a.service.stop();
    // 消し終わるまでは、錠を持ったまま
    expect(held(a)).toBe(true);
    gate.open();
    await done;
    await a.service.settled();
    expect([held(a), a.store.lock.attempts, a.store.repository.identity]).toEqual([false, attempts, undefined]);
  });

  test("消している間にアプリを終えても、消してから錠を外す", async () => {
    const a = await keyOnly();
    const { done, gate } = await clearing(a);
    a.service.close();
    gate.open();
    await done;
    await a.service.settled();
    expect([held(a), a.store.repository.identity]).toEqual([false, undefined]);
  });

  test("オフにしてオンにしたあとの呼び出しは、前の結果を待たない", async () => {
    const a = await keyOnly();
    const { done, gate } = await clearing(a);
    a.service.stop();
    a.service.start();
    const again = a.service.renewKey();
    again.catch(() => {});
    await settle();
    gate.open();
    await done;
    await fails(again, noKey);
    expect([held(a), a.store.repository.clears]).toEqual([true, 1]);
    expect(a.service.status()).toEqual(idle);
  });

  test.each([
    ["オフにする", false],
    ["オフにしてオンにする", true],
  ])("消せないのと%sが重なったら、消せなかったことを伝える", async (_, on) => {
    const a = await keyOnly();
    a.store.repository.failClear = true;
    const { done, gate } = await clearing(a);
    a.service.stop();
    if (on) a.service.start();
    gate.open();
    await fails(done, renewFailed);
    await a.service.settled();
    await settle();
    expect([held(a), canRenew(a), clock.pending, net.listeners.size]).toEqual([on, on, 0, 0]);
    expect(a.store.repository.identity).toBeDefined();
  });

  test("2 回押しても 1 回だけ消し、同じ結果を待つ", async () => {
    const a = await keyOnly();
    const { done, gate } = await clearing(a);
    const again = a.service.renewKey();
    gate.open();
    await Promise.all([done, again]);
    expect(a.store.repository.clears).toBe(1);

    // 読み込みの途中に 2 回押しても同じ
    await issue(a);
    const b = await reopen(a);
    b.service.stop();
    b.service.start();
    await Promise.all([b.service.renewKey(), b.service.renewKey()]);
    expect(b.store.repository.clears).toBe(2);
  });

  test("消している途中のコードの作成は、終わるのを待ち、新しい鍵で出る", async () => {
    const a = await keyOnly();
    const old = fingerprintOf(a);
    const { done, gate } = await clearing(a);
    expect(canRenew(a)).toBe(false);
    const issued = issue(a);
    await settle();
    expect(net.listeners.size).toBe(0);
    gate.open();
    await done;
    expect((await issued).fingerprint).not.toBe(old);
  });

  test("消せなければ、残った相手が戻ってつなぎに行き、もう一度で通る", async () => {
    const { a, b } = await connected();
    await stopped(a);
    b.store.repository.failClear = true;
    const dials = b.transport.dials;
    await fails(b.service.renewKey(), renewFailed);
    await settle();
    expect([names(b), canRenew(b), held(b), b.transport.dials]).toEqual([[a.name], true, true, dials + 1]);
    a.service.start();
    await clock.advance(60_000);
    expectJoined(a, b);

    b.store.repository.failClear = false;
    await b.service.renewKey();
    expectCleared(b);
  });

  test("読めない記録を消せなければ、読めないままで、もう一度試せる", async () => {
    const a = pc("a", "a", { started: false });
    a.store.repository.failLoad = true;
    a.store.repository.failClear = true;
    a.service.start();
    await fails(a.service.renewKey(), renewFailed);
    expect(a.service.status()).toEqual({ ...idle, blocked: unreadable, canRenewKey: true });
    expect(held(a)).toBe(false);
  });

  test("読めずに錠を外したあと、別の tsumugi が取っていれば、何も消さない", async () => {
    const a = pc("a", "a", { started: false });
    a.store.repository.identity = a.transport.createIdentity();
    a.store.repository.failLoad = true;
    a.service.start();
    await settle();
    a.store.lock.busy = true;
    await fails(a.service.renewKey(), usedByOther);
    expect(a.service.status()).toEqual({ ...idle, blocked: blockedByOther });
    expect([a.store.repository.clears, clock.pending]).toEqual([0, 1]);
  });

  test("オフ、鍵が無い、別の tsumugi、置き場所が分からないときは断り、何も消さない", async () => {
    const stoppedPC = await keyOnly();
    stoppedPC.service.stop();
    const fresh = pc("b");
    const other = pc("c", "c", { started: false });
    other.store.lock.busy = true;
    other.service.start();
    const unknown = pc("d", "d", { unavailable: "置き場所が分かりません" });

    await fails(stoppedPC.service.renewKey(), off);
    await fails(fresh.service.renewKey(), noKey);
    await fails(other.service.renewKey(), usedByOther);
    await fails(unknown.service.renewKey(), "いまの状態ではできません: 置き場所が分かりません");
    for (const p of [stoppedPC, fresh, other, unknown]) {
      expect([p.store.repository.clears, canRenew(p)]).toEqual([0, false]);
    }
  });
});

describe("送信の許可", () => {
  const notAllowable = "いまの状態ではできません: この相手の送信の許可は変更できません";
  const notSaved = "いまの状態ではできません: 送信の許可を保存できませんでした。もう一度試してください";
  const notStopped =
    "いまの状態ではできません: いまは送信を止めています。保存できなかったので、このまま tsumugi を開き直すと許可に戻ります。もう一度試してください";
  const allow = (p: PC, other: PC, on: boolean) => p.service.setSend(fingerprintOf(other), on);
  const accepts = (p: PC) => p.service.status().peers.map((peer) => peer.acceptsSend);
  const recorded = (p: PC) => [...p.store.repository.peers.values()].map((peer) => peer.acceptsSend);

  test("初めはオフで、オンは保存できてから効き、開き直しても残る。相手の側は変わらない", async () => {
    const { a, b } = await connected();
    expect([accepts(a), accepts(b), recorded(a)]).toEqual([[false], [false], [false]]);
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const done = allow(a, b, true);
    await settle();
    expect(accepts(a)).toEqual([false]);
    const published = a.events.events().length;
    gate.open();
    await done;
    expect([accepts(a), accepts(b), recorded(a)]).toEqual([[true], [false], [true]]);
    expect(a.events.events().slice(published)).toEqual([{ type: "RemoteChanged" }]);
    expect(accepts(await reopen(a))).toEqual([true]);
  });

  test("オフは保存を待たず、呼んだ区間で効いて知らせる", async () => {
    const { a, b } = await connected();
    await allow(a, b, true);
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const published = a.events.events().length;
    const done = allow(a, b, false);
    expect(accepts(a)).toEqual([false]);
    expect(a.events.events().slice(published)).toEqual([{ type: "RemoteChanged" }]);
    gate.open();
    await done;
    expect([accepts(a), recorded(a)]).toEqual([[false], [false]]);
  });

  test("オンを保存できなければ、投げて、オフのまま", async () => {
    const { a, b } = await connected();
    a.store.repository.failPeer = true;
    await expect(allow(a, b, true)).rejects.toThrow(notSaved);
    expect([accepts(a), recorded(a)]).toEqual([[false], [false]]);
  });

  test("オフを保存できなくても、起動の間はオフのままで、あとのオンが保存できればオンになる", async () => {
    const { a, b } = await connected();
    await allow(a, b, true);
    a.store.repository.failPeer = true;
    await expect(allow(a, b, false)).rejects.toThrow(notStopped);
    expect([accepts(a), recorded(a)]).toEqual([[false], [true]]);
    a.service.stop();
    a.service.start();
    await settle();
    expect(accepts(a)).toEqual([false]);
    await expect(allow(a, b, true)).rejects.toThrow(notSaved);
    expect(accepts(a)).toEqual([false]);
    a.store.repository.failPeer = false;
    await allow(a, b, true);
    expect([accepts(a), recorded(a)]).toEqual([[true], [true]]);
  });

  // 覚えた相手が新しいコードで来る。出した側と入れた側の両方が保存し直す
  const rejoin = async (a: PC, b: PC) => {
    await b.service.connect(a.address, await issue(a));
    await settle();
  };
  const sides = (which: string, a: PC, b: PC) => (which === "出した側" ? ([a, b] as const) : ([b, a] as const));

  // オンにしたあと、オフの保存に失敗する
  async function offFailed(own: PC, other: PC) {
    await allow(own, other, true);
    own.store.repository.failPeer = true;
    await expect(allow(own, other, false)).rejects.toThrow(notStopped);
    own.store.repository.failPeer = false;
  }

  test.each<[string, string, (own: PC, other: PC, a: PC, b: PC) => Promise<void>]>([
    ["出した側", "コードの入れ直し", (_, __, a, b) => rejoin(a, b)],
    ["入れた側", "コードの入れ直し", (_, __, a, b) => rejoin(a, b)],
    ["入れた側", "アドレスの変更", (own, other) => own.service.changeAddress(fingerprintOf(other), other.address)],
  ])("オフの保存に失敗した%sは、次の%sでオフも書き、許可し直すとオンになる", async (which, _, save) => {
    const { a, b } = await connected();
    const [own, other] = sides(which, a, b);
    await offFailed(own, other);
    const saves = own.store.repository.peerSaves;
    await save(own, other, a, b);
    expect(own.store.repository.peerSaves).toBeGreaterThan(saves);
    expect([accepts(own), recorded(own)]).toEqual([[false], [false]]);
    const reopened = await reopen(own);
    expect(accepts(reopened)).toEqual([false]);
    await allow(reopened, other, true);
    expect(accepts(await reopen(reopened))).toEqual([true]);
  });

  test.each<[string, string, (own: PC, other: PC, a: PC, b: PC) => Promise<void>]>([
    ["出した側", "コードの入れ直し", (_, __, a, b) => rejoin(a, b)],
    ["入れた側", "コードの入れ直し", (_, __, a, b) => rejoin(a, b)],
    ["入れた側", "アドレスの変更", (own, other) => own.service.changeAddress(fingerprintOf(other), other.address)],
  ])("%sでオンの保存を待つ間に%sをしても、オンで終わる", async (which, _, save) => {
    const { a, b } = await connected();
    const [own, other] = sides(which, a, b);
    await offFailed(own, other);
    const gate = new Gate();
    own.store.repository.saveGate = gate;
    const on = allow(own, other, true);
    await settle();
    const saved = save(own, other, a, b);
    await settle();
    gate.open();
    await Promise.all([on, saved]);
    await settle();
    expect([accepts(own), recorded(own)]).toEqual([[true], [true]]);
    expect(accepts(await reopen(own))).toEqual([true]);
  });

  test.each<[string, boolean[], boolean]>([
    ["変更のあとのオン", [true], true],
    ["オン、オフ、変更", [true, false], false],
  ])("オフの保存に失敗したあとも、最後に選んだほうで終わる(%s)", async (name, calls, last) => {
    const { a, b } = await connected();
    await offFailed(b, a);
    const gate = new Gate();
    b.store.repository.saveGate = gate;
    const change = () => b.service.changeAddress(fingerprintOf(a), a.address);
    const first = name === "変更のあとのオン" ? [change()] : [];
    const chosen = calls.map((on) => allow(b, a, on));
    const rest = name === "変更のあとのオン" ? [] : [change()];
    await settle();
    gate.open();
    await Promise.all([...first, ...chosen, ...rest]);
    expect([accepts(b), recorded(b)]).toEqual([[last], [last]]);
  });

  test.each(["出した側", "入れた側"] as const)("オンの%sは、コードを入れ直してもオンのまま", async (which) => {
    const { a, b } = await connected();
    const [own, other] = sides(which, a, b);
    await allow(own, other, true);
    const saves = own.store.repository.peerSaves;
    await rejoin(a, b);
    expect(own.store.repository.peerSaves).toBeGreaterThan(saves);
    expect([accepts(own), recorded(own)]).toEqual([[true], [true]]);
  });

  test.each([true, false])("許可の保存中に鍵を再作成すると、中断し、記録が残らない(保存が %s)", async (on) => {
    const { a, b } = await connected();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const done = allow(a, b, on);
    done.catch(() => {});
    await settle();
    const renewal = a.service.renewKey();
    await settle();
    gate.open();
    await renewal;
    await fails(done, "いまの状態ではできません: 鍵を再作成したので、中断しました");
    expect([names(a), records(a)]).toEqual([[], 0]);
  });

  test.each([true, false])("許可の保存中にオフにしてオンにすると、選んだほうを読み直す(保存が %s)", async (on) => {
    const { a, b } = await connected();
    if (!on) await allow(a, b, true);
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const done = allow(a, b, on);
    done.catch(() => {});
    await settle();
    a.service.stop();
    a.service.start();
    gate.open();
    await fails(done, off);
    await settle();
    expect([accepts(a), recorded(a)]).toEqual([[on], [on]]);
  });

  test("片方の相手の変更と失敗は、もう片方の許可に影響しない", async () => {
    const { a, b } = await connected();
    const c = pc("c");
    await join(c, a, await issue(a));
    await allow(a, b, true);
    expect(accepts(a)).toEqual([true, false]);
    await allow(a, c, true);
    a.store.repository.failPeer = true;
    await expect(allow(a, b, false)).rejects.toThrow(notStopped);
    expect(accepts(a)).toEqual([false, true]);
    a.store.repository.failPeer = false;
    await rejoin(a, c);
    await rejoin(a, b);
    expect([accepts(a), recorded(a)]).toEqual([
      [false, true],
      [false, true],
    ]);
    expect(accepts(await reopen(a))).toEqual([false, true]);
  });

  test.each<[string, boolean[], boolean]>([
    ["オンのあとのオフ", [true, false], false],
    ["オフのあとのオン", [false, true], true],
    ["オン、オフ、オン", [true, false, true], true],
    ["オフ、オン、オフ", [false, true, false], false],
  ])("保存を待つ間に続けて呼ぶと、最後が勝つ(%s)", async (_, calls, last) => {
    const { a, b } = await connected();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const done = calls.map((on) => allow(a, b, on));
    await settle();
    expect(accepts(a)).toEqual([false]);
    gate.open();
    await Promise.all(done);
    expect([accepts(a), recorded(a)]).toEqual([[last], [last]]);
  });

  test("オンの保存のあと、後ろのオフを保存している間も、オフのまま", async () => {
    const { a, b } = await connected();
    const first = new Gate();
    a.store.repository.saveGate = first;
    const on = allow(a, b, true);
    const off = allow(a, b, false);
    await settle();
    const second = new Gate();
    a.store.repository.saveGate = second;
    first.open();
    await on;
    expect([accepts(a), recorded(a)]).toEqual([[false], [true]]);
    second.open();
    await off;
    expect([accepts(a), recorded(a)]).toEqual([[false], [false]]);
  });

  test("覚えていない相手と、オフのときは、変えない", async () => {
    const { a, b } = await connected();
    const unknown = remote.newFingerprint("cd".repeat(32));
    for (const on of [true, false]) await expect(a.service.setSend(unknown, on)).rejects.toThrow(notAllowable);
    a.service.stop();
    await expect(allow(a, b, true)).rejects.toThrow(off);
  });

  test("取り消した相手には変えられず、覚え直すとオフから始まる", async () => {
    const { a, b } = await connected();
    await allow(a, b, true);
    await revoke(a, b);
    await expect(allow(a, b, true)).rejects.toThrow(notAllowable);
    expect(records(a)).toBe(0);
    await join(b, a, await issue(a));
    expect([accepts(a), recorded(a)]).toEqual([[false], [false]]);
  });

  test("取り消しを保存できなかった相手はオフで、覚え直してもオフから始まる", async () => {
    const { a, b } = await connected();
    await allow(a, b, true);
    a.store.repository.failRemove = true;
    await fails(revoke(a, b), notRemovedError);
    expect(accepts(a)).toEqual([false]);
    await expect(allow(a, b, true)).rejects.toThrow(notAllowable);
    await join(b, a, await issue(a));
    expect([accepts(a), recorded(a)]).toEqual([[false], [false]]);
  });

  test.each([true, false])("許可の保存中に取り消すと、記録が戻らない(保存が %s)", async (on) => {
    const { a, b } = await connected();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const done = allow(a, b, on);
    done.catch(() => {});
    await settle();
    const revoked = revoke(a, b);
    gate.open();
    await revoked;
    await fails(done, gone);
    expect([names(a), records(a)]).toEqual([[], 0]);
  });

  test("保存の順を待つ間に取り消すと、書かずに断る", async () => {
    const { a, b } = await connected();
    const gate = new Gate();
    a.store.repository.saveGate = gate;
    const first = allow(a, b, false);
    const second = allow(a, b, true);
    first.catch(() => {});
    second.catch(() => {});
    await settle();
    const saves = a.store.repository.peerSaves;
    const revoked = revoke(a, b);
    gate.open();
    await revoked;
    await expect(second).rejects.toThrow(notAllowable);
    expect([a.store.repository.peerSaves - saves, records(a)]).toEqual([1, 0]);
  });
});

describe("相手に 1 通送る", () => {
  const withSend: readonly remote.Operation[] = [...both, "send"];
  const canSend = (p: PC) => p.service.status().peers.map((peer) => peer.canSend);

  test("canSend は、両方の操作に send があって、つながっている間だけ", async () => {
    const { a, b } = await pair(withSend, withSend);
    expect(canSend(a)).toEqual([true]);
    b.service.stop();
    await settle();
    expect(canSend(a)).toEqual([false]);
  });

  test("相手の操作に send が無ければ、canSend は false", async () => {
    const { a } = await pair(withSend, both);
    expect(canSend(a)).toEqual([false]);
  });

  test("知らない理由で断られたら受け付けられなかったと出し、同じ接続で次の送信ができる", async () => {
    const a = pc("a", "a の名前", { operations: withSend });
    const code = await issue(a);
    const peer = await raw(a);
    await peer.send({ type: "pair", version: 1, secret: code.secret });
    await peer.send({ ...hello([1]), operations: withSend });
    await a.service.approve(requestOf(a).id);
    await settle();
    const requests = () => messages(peer.received).filter((m) => m.type === "request");
    const send = (sendId: string) => a.service.send(peerOf(a).fingerprint, "x", "文", sendId);

    const first = send("s1").catch((e: unknown) => e);
    await settle();
    await peer.send({ type: "refused", id: requests()[0]?.id, reason: "まだ知らない理由" });
    expect(await first).toMatchObject({ message: "いまの状態ではできません: 相手の PC で受け付けられませんでした" });

    const second = send("s2");
    await clock.advance(1000);
    await peer.send({ type: "response", id: requests()[1]?.id, body: "{}", last: true });
    expect(await second).toBe("sent");
    expect(peer.conn.isClosed).toBe(false);
  });

  test.each<[string, string, string, string]>([
    ["エージェントの ID", "", "文", "id"],
    ["文", "x", " ", "id"],
    ["送信の ID", "x", "文", ""],
  ])("%sの形が違えば、つながりを見る前に断る", async (_, agentId, text, sendId) => {
    const p = pc("a");
    const fingerprint = remote.newFingerprint("ab".repeat(32));
    await expect(p.service.send(fingerprint, agentId, text, sendId)).rejects.toThrow(ValidationError);
    await fails(p.service.send(fingerprint, "x", "文", "id"), notConnected);
  });
});
