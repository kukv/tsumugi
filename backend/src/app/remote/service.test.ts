import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { ConflictError, ValidationError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { Recorder } from "../apptest/recorder";
import { settle } from "../apptest/settle";
import { FakeCatalog, type FakeConn, FakeClock, FakeNetwork, FakeTransport, Gate } from "./remotetest/fake";
import { Service } from "./service";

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

function pc(host: string, name = `${host} の名前`, unavailable?: string) {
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
    after: clock.after,
    focused: () => window.focused,
    notify: (id) => notified.push(id),
    unavailable,
  });
  service.start();
  secrets.push(name);
  return { host, address: remote.newAddress(host), transport, events, service, notified, window, catalog };
}

type PC = ReturnType<typeof pc>;

// コードも相手も要求も無い状態
const idle = { code: undefined, addresses: [], peers: [], request: undefined, waitingNumber: undefined };

const names = (p: PC) => p.service.status().peers.map((peer) => peer.name);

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
    await fails(c.service.connect(a.address, first), "いまの状態ではできません: 相手の PC に届きません");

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
      { type: "hello", protocols: [1], name: "", operations: ["tasks"] },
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

  test("オンでは、状態もコードの作成も接続も同じ理由で断り、待ち受けも接続も鍵の用意もしない", async () => {
    const a = pc("192.0.2.1", "a", unavailable);
    const calls = [spyOn(a.transport, "createIdentity"), spyOn(a.transport, "listen"), spyOn(a.transport, "dial")];
    const code = remote.newCode(remote.newFingerprint("ab".repeat(32)), new Uint8Array(16));

    expect(() => a.service.status()).toThrow(refusal);
    await expect(a.service.issueCode()).rejects.toThrow(refusal);
    await expect(a.service.connect(remote.newAddress("192.0.2.2"), code)).rejects.toThrow(refusal);
    for (const call of calls) expect(call).not.toHaveBeenCalled();
    expect(a.events.events()).toEqual([]);
  });

  test("オフにすると、ほかのオフと同じになる", async () => {
    const a = pc("192.0.2.1", "a", unavailable);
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
    expect(a.service.status()).toEqual(idle);
  });

  test("期限のタイマーが遅れても、切れたコードは出さず、つなぎに来た相手を切って待ち受けをやめる", async () => {
    const a = pc("a");
    await issue(a);
    const published = a.events.events().length;
    clock.jump(remote.codeLifetimeMs - 1);
    expect(a.service.status().code).toBeDefined();
    clock.jump(1);
    expect(a.service.status()).toEqual(idle);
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
    await join(pc("c"), a, await issue(a));
    await join(b, a, await issue(a));
    await settle();
    expect(names(a)).toEqual(["c の名前", "b の名前"]);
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

  test("接続中でも、待ち受け中でも、すぐに全部捨て、次は別の鍵になる", async () => {
    const { a } = await connected();
    const before = await issue(a);
    a.service.stop();
    expect(a.service.status()).toEqual(idle);
    expect(net.listeners.size).toBe(0);
    await settle();
    nothingLeft(a);
    expect(clock.pending).toBe(0);
    a.service.start();
    expect((await issue(a)).fingerprint).not.toBe(before.fingerprint);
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
    expect(link.accepted.widened).toBe(1);
    await approved;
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
    expect(b.service.status()).toEqual(idle);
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
    // large は、自分が出した接続が切れて、いったん相手がいなくなる
    expect(names(large)).toEqual([]);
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
  // 許可を待ち始めた
  expect(count(b)).toBe(1);
  await a.service.approve(requestOf(a).id);
  await done;
  // 相手が増えた
  expect(count(a)).toBe(4);
  expect(count(b)).toBe(2);
  b.service.stop();
  await settle();
  expect(count(a)).toBe(5);
  expect(count(b)).toBe(3);

  // 要求が消えたことと、待つのが終わったことも知らせる
  b.service.start();
  const second = await start(b, a, await issue(a));
  const failed = fails(second.done, notApproved);
  const before = [count(a), count(b)];
  a.service.reject(requestOf(a).id);
  await failed;
  expect([count(a), count(b)]).toEqual([before[0] + 1, before[1] + 1]);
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
