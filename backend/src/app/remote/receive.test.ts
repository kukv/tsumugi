// 相手から届いた 1 通を受ける側。本物の Service、Manager、OrchestrationService をつなぎ、相手の通信は 1 行ずつ送る。
import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as model from "../../domain/model/model";
import * as remote from "../../domain/remote/remote";
import * as settings from "../../domain/settings/settings";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import { Recorder } from "../apptest/recorder";
import { settle } from "../apptest/settle";
import { Service as Orchestration } from "../orchestration/service";
import { type Env, newEnv, permissionEvent, permissionItem, turnEnd, waitStatus } from "../session/helpers.test";
import {
  FakeCatalog,
  FakeClock,
  FakeNetwork,
  FakeTransport,
  Gate,
  MemoryLock,
  MemoryRepository,
} from "./remotetest/fake";
import { Service } from "./service";

const text = "届いた文の目印";
const peerName = "書斎の PC の目印";
const withSend: readonly remote.Operation[] = ["tasks", "timeline", "send"];

let net: FakeNetwork;
let clock: FakeClock;
let randoms: number;
let logs: Mock<(...a: unknown[]) => void>[];

beforeEach(() => {
  net = new FakeNetwork();
  clock = new FakeClock();
  randoms = 0;
  logs = (["log", "info", "debug", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation(() => {}),
  );
});

// どの場合も、文と相手の名前をログに出していない
afterEach(() => {
  const out = Bun.inspect(
    logs.flatMap((l) => l.mock.calls),
    { depth: Infinity },
  );
  for (const l of logs) l.mockRestore();
  expect(out).not.toContain(text);
  expect(out).not.toContain(peerName);
});

type Catalog = ConstructorParameters<typeof Service>[0]["catalog"];

function pc(host: string, name: string, catalog: Catalog, ops = withSend, repository = new MemoryRepository()) {
  const events = new Recorder();
  const service = new Service({
    catalog,
    transport: new FakeTransport(net, host),
    publisher: events,
    now: clock.now,
    random: (bytes) => new Uint8Array(bytes).fill(++randoms),
    name,
    operations: ops,
    after: clock.after,
    focused: () => false,
    notify: () => {},
    unavailable: undefined,
    repository,
    lock: new MemoryLock(),
  });
  service.start();
  return { service, address: remote.newAddress(host) };
}

// env のエージェントに渡す、この PC の Catalog
function catalogOf(env: Env): Catalog {
  const orchestration = new Orchestration({
    tasks: env.store,
    spawner: undefined as never,
    settings: undefined as never,
    models: undefined as never,
    sessions: env.m,
    timeline: env.tl,
    reviews: { required: async () => false },
    now: clock.now,
  });
  return {
    workspaces: async () => [],
    tasks: async () => [await env.store.findByAgent(env.id)],
    status: (id) => env.m.status(id),
    timeline: (id) => env.m.timeline(id),
    send: (id, m) => orchestration.sendFromPeer(id, m),
    hasMessage: (id, messageID) => env.m.hasMessage(id, messageID),
  };
}

// この PC(a)と、送ってくる相手(b)をつなぐ。allow が偽なら、送信は許していない
async function setup(o: { allow?: boolean; operations?: readonly remote.Operation[] } = {}) {
  const env = newEnv("");
  const a = pc("a", "この PC", catalogOf(env), o.operations ?? withSend);
  const b = pc("b", peerName, new FakeCatalog());
  await a.service.issueCode();
  const code = remote.parseCode(a.service.status().code ?? "");
  const joining = b.service.connect(a.address, code);
  joining.catch(() => {});
  await settle();
  await a.service.approve(a.service.status().request?.id ?? "");
  await joining;
  await settle();
  const peer = a.service.status().peers[0]?.fingerprint;
  if (peer === undefined) throw new Error("相手がいない");
  if (o.allow !== false) await a.service.setSend(peer, true);

  let lastID = 100;
  const link = () => {
    const l = net.links.at(-1);
    if (l === undefined) throw new Error("接続が無い");
    return l;
  };
  // 1 通送る。answer は、その頼みへの答え(返っていなければ undefined)
  const post = async (sendId = "s1", over: { text?: string; agent?: string } = {}) => {
    const id = ++lastID;
    const { dialed, accepted } = link();
    dialed.send(
      JSON.stringify({ type: "request", id, operation: "send", agent: env.id.toString(), text, sendId, ...over }),
    );
    await settle();
    const answer = () => {
      const got = accepted.sent
        .map((line) => JSON.parse(line) as { type: string; id?: number; reason?: string; body?: string })
        .find((m) => m.id === id && (m.type === "response" || m.type === "refused"));
      if (got === undefined) return undefined;
      return got.type === "refused" ? got.reason : got.body === "{}" ? "accepted" : got.body;
    };
    return { answer };
  };
  // 送って、答えまで進める。次の頼みを待たせないように、答える間隔もあける
  const send = async (sendId = "s1", over: { text?: string; agent?: string } = {}) => {
    const p = await post(sendId, over);
    await clock.advance(500);
    return p.answer();
  };
  const messages = async () =>
    (await env.tl.list(env.id)).filter((ev): ev is timeline.MessageEvent => ev.kind === "message");
  // 宛先のエージェントに渡った文(最初に起動するのは宛先。あとはリードへの写しのための起動)
  const delivered = () => env.cli.processes()[0]?.sent() ?? [];
  return { env, a, b, peer, link, post, send, messages, delivered };
}

type Setup = Awaited<ReturnType<typeof setup>>;

describe("相手からの送信", () => {
  test("許可した相手の文は、覚えた名前を添えて記録し、エージェントに渡し、受け付けたと返す", async () => {
    const e = await setup();
    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toMatchObject([{ role: "user", text, via: peerName }]);
    expect(e.delivered()).toEqual([text]);
    // リードには、別の PC から届いたと分かる写しが、PC の名前なしで届く
    await settle();
    expect(e.env.cli.processes()[1]?.sent()).toEqual([`［別の PC の利用者 → tsumugi］${text}`]);
  });

  test("表示の向きを変える文字と、改行とタブ以外の制御文字を除いてから記録して渡す", async () => {
    const e = await setup();
    expect(await e.send("s1", { text: "a\u202eb\u0007c\r\n\td\u2066e" })).toBe("accepted");
    expect((await e.messages())[0]?.text).toBe("abc\n\tde");
    expect(e.delivered()).toEqual(["abc\n\tde"]);
  });

  test("除いたあとに空白だけなら failed で、起動しない", async () => {
    const e = await setup();
    expect(await e.send("s1", { text: "\u202e \u0007\u200b\u3164" })).toBe("failed");
    expect(e.env.cli.starts()).toEqual([]);
    expect(await e.messages()).toEqual([]);
  });

  test("画面に出ない文字を除いてから記録して渡し、表示に要るものは残す", async () => {
    const e = await setup();
    const shown = "か\u3099 ❤\ufe0f 👩\u200d💻\n\t";
    expect(await e.send("s1", { text: `a\u200bb\u{e0041}\u3164\ufff9${shown}` })).toBe("accepted");
    expect((await e.messages())[0]?.text).toBe(`ab${shown}`);
    expect(e.delivered()).toEqual([`ab${shown}`]);
  });

  test.each(["\u200b\u3164\u2800", "\u200c\u200d\ufe0f", "\ud83d \ude00"])(
    "見える文字が無い文は failed で、記録も起動もしない %j",
    async (unseen) => {
      const e = await setup();
      expect(await e.send("s1", { text: unseen })).toBe("failed");
      expect(e.env.cli.starts()).toEqual([]);
      expect(await e.messages()).toEqual([]);
    },
  );

  test.each(["🇯🇵", "1\ufe0f\u20e3", "مرحبا", "?!…→★"])("%s だけの文は受け付ける", async (shown) => {
    const e = await setup();
    expect(await e.send("s1", { text: shown })).toBe("accepted");
    expect(e.delivered()).toEqual([shown]);
  });

  test("長さは、除く前の受け取った文で数える", async () => {
    const e = await setup();
    const full = "a".repeat(remote.maxSendLength);
    expect(await e.send("s1", { text: `${full}\u200b` })).toBe("failed");
    expect(e.env.cli.starts()).toEqual([]);
    expect(await e.messages()).toEqual([]);
  });

  test("許可が無ければ denied で、起動も記録もしない", async () => {
    const e = await setup({ allow: false });
    expect(await e.send()).toBe("denied");
    expect(e.env.cli.starts()).toEqual([]);
    expect(await e.messages()).toEqual([]);
  });

  test("許可があっても、operations に send が無ければ unsupported", async () => {
    const e = await setup({ operations: remote.operations });
    expect(await e.send()).toBe("unsupported");
    expect(await e.messages()).toEqual([]);
  });

  test("知らないエージェントは not_found", async () => {
    const e = await setup();
    expect(await e.send("s1", { agent: agent.newID().toString() })).toBe("not_found");
    expect(await e.messages()).toEqual([]);
  });

  test("アーカイブしたタスクは not_found", async () => {
    const e = await setup();
    const t = await e.env.store.findByAgent(e.env.id);
    await e.env.store.update(t.id, (cur) => cur.archive());
    expect(await e.send()).toBe("not_found");
    expect(await e.messages()).toEqual([]);
  });

  test("閉じたエージェントは unavailable", async () => {
    const e = await setup();
    const t = await e.env.store.findByAgent(e.env.id);
    await e.env.store.update(t.id, (cur) => task.closeAgent(cur, e.env.id, new Date(0)));
    expect(await e.send()).toBe("unavailable");
    expect(await e.messages()).toEqual([]);
  });

  test("起動できなければ failed で、同じ ID で送り直せる", async () => {
    const e = await setup();
    e.env.cli.failStart(new Error("起動できません"));
    expect(await e.send()).toBe("failed");
    e.env.cli.failStart(undefined);
    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toHaveLength(1);
  });

  test("1 分に 11 通目は busy で、時間がたてば通る", async () => {
    const e = await setup();
    for (let i = 0; i < 10; i++) expect(await e.send(`s${i}`)).toBe("accepted");
    expect(await e.send("s10")).toBe("busy");
    expect(await e.messages()).toHaveLength(10);
    await clock.advance(60_000);
    expect(await e.send("s10")).toBe("accepted");
    expect(await e.messages()).toHaveLength(11);
  });
});

describe("起動を待つ間に受け付けなくなる", () => {
  test.each<[string, (e: Setup) => unknown, string | undefined]>([
    ["切断", (e) => e.link().dialed.close(), undefined],
    ["オフ", (e) => e.a.service.stop(), undefined],
    ["取り消し", (e) => e.a.service.revoke(e.peer), undefined],
    ["鍵の再作成", (e) => e.a.service.renewKey(), undefined],
    ["許可のオフ", (e) => e.a.service.setSend(e.peer, false), "denied"],
    ["20 秒の経過", () => clock.advance(20_001), "busy"],
  ])("%sが起きたら、記録にもエージェントにも渡らない", async (_, cut, answer) => {
    const e = await setup();
    const release = e.env.cli.holdStart();
    const sending = await e.post();
    await cut(e);
    await settle();
    release();
    await clock.advance(500);

    expect(await e.messages()).toEqual([]);
    expect(e.delivered()).toEqual([]);
    expect(sending.answer()).toBe(answer);
  });

  test("ちょうど 20 秒なら受け付ける", async () => {
    const e = await setup();
    const release = e.env.cli.holdStart();
    const sending = await e.post();
    // 打ち切りの時計より admit が先に来る順
    clock.jump(20_000);
    release();
    await settle();
    expect(sending.answer()).toBe("accepted");
  });

  test("前の頼みに待たされた時間も、20 秒に数える", async () => {
    const e = await setup();
    const first = e.env.cli.holdStart();
    await e.post("s1");
    // 同じ接続の次の頼みは、前の答えを待つ
    const second = await e.post("s2");
    await clock.advance(20_001);
    first();
    await clock.advance(500);
    expect(second.answer()).toBe("busy");
    expect(await e.messages()).toEqual([]);
  });
});

describe("つながる前に届いた送信", () => {
  test("入れた側が相手を覚える間に届き、20 秒を過ぎて覚え終わったら busy で、記録しない", async () => {
    const env = newEnv("");
    const b = pc("b", peerName, new FakeCatalog());
    await b.service.issueCode();
    const code = remote.parseCode(b.service.status().code ?? "");
    // 前に覚えて、送信を許してある相手のコードを入れ直す
    const repository = new MemoryRepository();
    repository.identity = new FakeTransport(net, "a").createIdentity();
    repository.peers.set(code.fingerprint, {
      fingerprint: code.fingerprint,
      name: peerName,
      issued: true,
      address: undefined,
      acceptsSend: true,
    });
    const a = pc("a", "この PC", catalogOf(env), withSend, repository);
    await settle();
    const save = new Gate();
    repository.saveGate = save;
    const joining = a.service.connect(b.address, code);
    joining.catch(() => {});
    await settle();
    await b.service.approve(b.service.status().request?.id ?? "");
    await settle();

    const link = net.links.at(-1);
    if (link === undefined) throw new Error("接続が無い");
    const request = { type: "request", id: 101, operation: "send", agent: env.id.toString(), text, sendId: "s1" };
    link.accepted.send(JSON.stringify(request));
    await clock.advance(20_001);
    save.open();
    await joining;
    await clock.advance(500);

    expect(link.dialed.sent.map((line) => JSON.parse(line) as unknown)).toContainEqual({
      type: "refused",
      id: 101,
      reason: "busy",
    });
    expect(await env.tl.list(env.id)).toEqual([]);
    expect(env.cli.starts()).toEqual([]);
  });
});

describe("同じ文が 2 度届かない", () => {
  test("受け付けた返事の前に切れ、新しい接続で同じ ID が来ても、記録は 1 つで受け付けたと返る", async () => {
    const e = await setup();
    const release = e.env.tl.holdAppend((ev) => ev.kind === "message");
    const first = await e.post();
    const links = net.links.length;
    e.link().dialed.close();
    await settle();
    release();
    await settle();
    await clock.advance(5_000);
    expect(net.links.length).toBeGreaterThan(links);
    expect(first.answer()).toBeUndefined();

    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toHaveLength(1);
    expect(e.delivered()).toEqual([text]);
  });

  test("処理中の同じ ID は busy", async () => {
    const e = await setup();
    const release = e.env.cli.holdStart();
    await e.post();
    e.link().dialed.close();
    await clock.advance(5_000);
    const again = await e.post();
    await clock.advance(500);
    expect(again.answer()).toBe("busy");
    release();
    await settle();
  });

  test("記録済みの ID を、待ちが一杯の接続で送り直しても busy と答えず、記録は増えない", async () => {
    const e = await setup();
    e.env.cli.failNextSend(0, new Error("送れません"));
    expect(await e.send()).toBe("uncertain");
    // 会話の読み取りを止めて、同じ接続の待ちを一杯にする
    const list = e.env.tl.list.bind(e.env.tl);
    const g = gated(list);
    e.env.tl.list = g.held;
    for (let id = 1; id <= 5; id++) {
      const request = { type: "request", id, operation: "timeline", agent: e.env.id.toString() };
      e.link().dialed.send(JSON.stringify(request));
    }
    await settle();
    expect(g.state.waiting).toBe(1);

    const again = await e.post();
    expect(again.answer()).toBe("uncertain");
    e.env.tl.list = list;
    g.open();
    await settle();
    expect(await e.messages()).toHaveLength(1);
  });

  test("断った ID は、許可したあとに送り直せる", async () => {
    const e = await setup({ allow: false });
    expect(await e.send()).toBe("denied");
    await e.a.service.setSend(e.peer, true);
    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toHaveLength(1);
  });

  test("受け付けた ID は、許可をやめたあとも受け付けたと返し、増やさない", async () => {
    const e = await setup();
    expect(await e.send()).toBe("accepted");
    await e.a.service.setSend(e.peer, false);
    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toHaveLength(1);
  });
});

describe("記録の前後の失敗", () => {
  test("書き込みに失敗し、記録に無ければ failed。同じ ID の送り直しを受け付け、記録は 1 つ", async () => {
    const e = await setup();
    e.env.tl.failAppend(new Error("書けません"));
    expect(await e.send()).toBe("failed");
    e.env.tl.failAppend(undefined);
    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toHaveLength(1);
  });

  test("書き込みがエラーを返して行が残れば uncertain。同じ ID で増えず、文は画面に出る", async () => {
    const e = await setup();
    e.env.tl.failAfterWrite(new Error("fsync"));
    expect(await e.send()).toBe("uncertain");
    e.env.tl.failAfterWrite(undefined);
    expect(await e.send()).toBe("uncertain");
    expect(await e.messages()).toHaveLength(1);
    expect(e.delivered()).toEqual([]);
    const shown = e.env.rec
      .events()
      .filter((ev) => ev.type === "AgentEventAppended" && ev.event.kind === "message" && ev.event.text === text);
    expect(shown).toHaveLength(1);
  });

  test("渡すところで失敗したら uncertain。同じ ID で増えず、別の ID は受け付け、溜め置きは増えない", async () => {
    const e = await setup();
    e.env.cli.failNextSend(0, new Error("送れません"));
    expect(await e.send()).toBe("uncertain");
    expect(await e.send()).toBe("uncertain");
    expect(await e.messages()).toHaveLength(1);
    expect(await e.env.box.list(e.env.id)).toEqual([]);

    e.env.cli.processes()[0]?.failSend(0, undefined);
    e.env.cli.processes()[0]?.emit(turnEnd());
    await waitStatus(e.env, "idle");
    expect(await e.send("s2")).toBe("accepted");
    expect(await e.messages()).toHaveLength(2);
  });

  test.each([
    ["記録に無ければ受け付ける", false, "accepted"],
    ["記録にあれば uncertain で増えない", true, "uncertain"],
  ])("読み直しも失敗したら uncertain。読めるようになると、%s", async (_, written, answer) => {
    const e = await setup();
    // 起動でも記録を読むので、先に起動しておく
    expect(await e.send("s0")).toBe("accepted");
    const err = new Error("書けません");
    if (written) e.env.tl.failAfterWrite(err);
    else e.env.tl.failAppend(err);
    e.env.tl.failList(new Error("読めません"));
    expect(await e.send()).toBe("uncertain");
    // 読めないままでは、記録を増やさない
    e.env.tl.failAppend(undefined);
    e.env.tl.failAfterWrite(undefined);
    expect(await e.send()).toBe("uncertain");
    e.env.tl.failList(undefined);
    expect(await e.messages()).toHaveLength(written ? 2 : 1);

    expect(await e.send()).toBe(answer);
    expect(await e.messages()).toHaveLength(2);
  });
});

// fn を、返した open が呼ばれるまで始めない。open に渡したものは、fn の代わりに流す
function gated<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const gate = Promise.withResolvers<((...args: A) => Promise<R>) | undefined>();
  const state = { waiting: 0 };
  const held = async (...args: A): Promise<R> => {
    state.waiting++;
    const instead = await gate.promise;
    return (instead ?? fn)(...args);
  };
  return { held, state, open: (instead?: (...args: A) => Promise<R>) => gate.resolve(instead) };
}

describe("返事は 20 秒で打ち切る", () => {
  // 起動を止めた状態で 1 通送り、打ち切られるまで進める
  async function timedOut() {
    const e = await setup();
    const release = e.env.cli.holdStart();
    const sending = await e.post();
    await clock.advance(20_000);
    return { e, release, sending };
  }

  test("起動が終わらなくても busy を返し、同じ接続の一覧と会話の取り直しが通る", async () => {
    const e = await setup();
    const release = e.env.cli.holdStart();
    const sending = await e.post();
    const theirs = e.b.service.status().peers[0]?.fingerprint;
    if (theirs === undefined) throw new Error("相手がいない");
    const got: string[] = [];
    void e.b.service.tasks(theirs).then(() => got.push("一覧"));
    void e.b.service.timeline(theirs, e.env.id.toString()).then(() => got.push("会話"));

    await clock.advance(19_999);
    expect(sending.answer()).toBeUndefined();
    expect(got).toEqual([]);
    await clock.advance(1);
    expect(sending.answer()).toBe("busy");
    await clock.advance(2_000);
    expect(got.sort()).toEqual(["一覧", "会話"].sort());
    release();
    await settle();
  });

  test("あとで起動が終わっても記録せず、停止中に戻し、同じ ID で送り直せる", async () => {
    const { e, release } = await timedOut();
    release();
    await settle();
    expect(await e.messages()).toEqual([]);
    expect(e.delivered()).toEqual([]);
    expect(e.env.cli.processes()[0]?.stops()).toBe(1);
    expect(e.env.m.status(e.env.id)).toBe("stopped");

    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toHaveLength(1);
  });

  test.each<[string, (e: Setup) => () => void]>([
    [
      "タスクの読み取り",
      (e) => {
        const find = e.env.store.findByAgent.bind(e.env.store);
        const g = gated(find);
        e.env.store.findByAgent = g.held;
        return () => {
          e.env.store.findByAgent = find;
          g.open();
        };
      },
    ],
    [
      "手元の送信の順番",
      (e) => {
        const release = e.env.cli.holdStart();
        void e.env.m.send(e.env.id, "手元の文", []);
        return release;
      },
    ],
  ])("%sを待っていても busy で打ち切り、あとから記録しない", async (_, hold) => {
    const e = await setup();
    const release = hold(e);
    await settle();
    const sending = await e.post();
    await clock.advance(20_000);
    expect(sending.answer()).toBe("busy");
    release();
    await settle();
    expect((await e.messages()).map((m) => m.text)).not.toContain(text);
    expect(e.delivered()).not.toContain(text);
  });

  test("打ち切りの時計が遅れていても、20 秒を過ぎた文は記録せず busy", async () => {
    const e = await setup();
    const release = e.env.cli.holdStart();
    const sending = await e.post();
    clock.jump(20_001);
    release();
    await settle();
    expect(sending.answer()).toBe("busy");
    expect(await e.messages()).toEqual([]);
  });

  test("admit と同じ時刻でも、admit が先なら busy と答えない", async () => {
    const e = await setup();
    const release = e.env.cli.holdStart();
    const append = e.env.tl.holdAppend((ev) => ev.kind === "message");
    const sending = await e.post();
    clock.jump(20_000);
    release();
    await settle();
    await clock.advance(0);
    expect(sending.answer()).toBe("uncertain");
    append();
    await settle();
    expect(await e.messages()).toHaveLength(1);
  });

  type Outcome = "受け付けた" | "記録にある" | "記録に無い" | "未確認";

  test.each<[Outcome, string, number]>([
    ["受け付けた", "accepted", 1],
    ["記録にある", "uncertain", 1],
    ["記録に無い", "accepted", 1],
    ["未確認", "uncertain", 1],
  ])("記録の保存中に打ち切ると uncertain。裏が「%s」で終わったあとの同じ ID は %s", async (outcome, again, count) => {
    const e = await setup();
    const append = e.env.tl.append.bind(e.env.tl);
    const g = gated(append);
    e.env.tl.append = (id, ev) => (ev.kind === "message" ? g.held(id, ev) : append(id, ev));
    const sending = await e.post();
    expect(g.state.waiting).toBe(1);
    await clock.advance(20_000);
    expect(sending.answer()).toBe("uncertain");
    // 記録に進んだ ID を、処理中に送り直す
    expect(await e.send()).toBe("uncertain");

    e.env.tl.append = append;
    const fail = new Error(`書けません ${text}`);
    if (outcome === "未確認") e.env.tl.failList(new Error(`読めません ${text}`));
    g.open(
      outcome === "受け付けた"
        ? undefined
        : async (id, ev) => {
            if (outcome === "記録にある") await append(id, ev);
            throw fail;
          },
    );
    await settle();
    // 未確認は、読めるようになったあと、行が残っていた場合にする
    if (outcome === "未確認") {
      e.env.tl.failList(undefined);
      await append(e.env.id, {
        kind: "message",
        at: clock.now(),
        role: "user",
        text,
        messageID: "m1",
        via: peerName,
      });
    }
    expect(await e.send()).toBe(again);
    expect(await e.messages()).toHaveLength(count);
  });

  test.each([
    ["受け付けた", "accepted"],
    ["記録にある", "uncertain"],
  ] as const)(
    "エージェントに渡す途中で打ち切ると uncertain。裏が「%s」で終わったあとの同じ ID は %s",
    async (outcome, again) => {
      const e = await setup();
      expect(await e.send("s0")).toBe("accepted");
      const p = e.env.cli.processes()[0];
      if (p === undefined) throw new Error("プロセスが無い");
      const sendUser = p.sendUser.bind(p);
      const g = gated(sendUser);
      p.sendUser = g.held;
      const sending = await e.post("s1");
      expect(g.state.waiting).toBe(1);
      await clock.advance(20_000);
      expect(sending.answer()).toBe("uncertain");
      expect(await e.send("s1")).toBe("uncertain");

      p.sendUser = sendUser;
      g.open(
        outcome === "受け付けた"
          ? undefined
          : async () => {
              throw new Error(`送れません ${text}`);
            },
      );
      await settle();
      expect(await e.send("s1")).toBe(again);
      expect(await e.messages()).toHaveLength(2);
    },
  );

  // 読み直せず未確認になった ID を作る
  async function unconfirmed() {
    const e = await setup();
    // 起動でも記録を読むので、先に起動しておく
    expect(await e.send("s0")).toBe("accepted");
    e.env.tl.failAppend(new Error("書けません"));
    e.env.tl.failList(new Error("読めません"));
    expect(await e.send()).toBe("uncertain");
    e.env.tl.failAppend(undefined);
    e.env.tl.failList(undefined);
    return e;
  }

  test("未確認の ID の読み直しを待つ間に打ち切ると uncertain。記録に無くても、あとから記録しない", async () => {
    const e = await unconfirmed();
    const list = e.env.tl.list.bind(e.env.tl);
    const g = gated(list);
    e.env.tl.list = g.held;
    const sending = await e.post();
    await clock.advance(20_000);
    expect(sending.answer()).toBe("uncertain");
    // 読み直しが終わらないうちに送り直す
    expect(await e.send()).toBe("uncertain");

    e.env.tl.list = list;
    g.open();
    await settle();
    expect(await e.messages()).toHaveLength(1);
    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toHaveLength(2);
  });

  test("読み直せないまま打ち切ったあとも、未確認の覚えは残る", async () => {
    const e = await unconfirmed();
    const list = e.env.tl.list.bind(e.env.tl);
    const g = gated(list);
    e.env.tl.list = g.held;
    const sending = await e.post();
    await clock.advance(20_000);
    expect(sending.answer()).toBe("uncertain");

    e.env.tl.list = list;
    g.open(async () => {
      throw new Error("読めません");
    });
    await settle();
    // 覚えが残っていれば、許可が無くても denied ではなく読み直す
    await e.a.service.setSend(e.peer, false);
    e.env.tl.failList(new Error("読めません"));
    expect(await e.send()).toBe("uncertain");
  });

  test("未確認の ID が記録に無いと分かったあとで打ち切ると busy", async () => {
    const e = await unconfirmed();
    const release = e.env.box.holdList();
    const sending = await e.post();
    await clock.advance(20_000);
    expect(sending.answer()).toBe("busy");
    release();
    await settle();
    expect(await e.messages()).toHaveLength(1);
  });

  test("起動が終わらない間、その相手の次の送信は、つなぎ直しても busy。ほかの相手の送信は通る", async () => {
    const e = await setup();
    const c = pc("c", "別の相手", new FakeCatalog());
    await e.a.service.issueCode();
    const joining = c.service.connect(e.a.address, remote.parseCode(e.a.service.status().code ?? ""));
    joining.catch(() => {});
    await settle();
    await e.a.service.approve(e.a.service.status().request?.id ?? "");
    await joining;
    await settle();
    const other = net.links.at(-1);
    const otherPeer = e.a.service.status().peers.find((p) => p.fingerprint !== e.peer)?.fingerprint;
    if (other === undefined || otherPeer === undefined) throw new Error("ほかの相手がいない");
    await e.a.service.setSend(otherPeer, true);
    const b = net.links.at(-2);
    if (b === undefined) throw new Error("接続が無い");
    const request = (agentID: string, sendId: string) =>
      JSON.stringify({ type: "request", id: 500, operation: "send", agent: agentID, text, sendId });

    // 宛先の起動だけを止める
    const start = e.env.cli.start.bind(e.env.cli);
    const g = gated(start);
    e.env.cli.start = g.held;
    b.dialed.send(request(e.env.id.toString(), "s1"));
    await clock.advance(20_000);
    e.env.cli.start = start;

    const lead = (await e.env.store.findByAgent(e.env.id)).lead?.id.toString() ?? "";
    other.dialed.send(request(lead, "s1"));
    await clock.advance(500);
    expect(other.accepted.sent.map((line) => JSON.parse(line) as unknown)).toContainEqual({
      type: "response",
      id: 500,
      body: "{}",
      last: true,
    });

    b.dialed.close();
    await clock.advance(5_000);
    expect(await e.send("s1")).toBe("busy");
    expect(await e.send("s2")).toBe("busy");
    g.open();
    await settle();
  });

  test.each<[string, (e: Setup) => Promise<void>]>([
    ["取り消し", (e) => e.a.service.revoke(e.peer)],
    ["オフ", async (e) => e.a.service.stop()],
    ["鍵の再作成", (e) => e.a.service.renewKey()],
    ["アプリの終了", async (e) => e.a.service.close()],
  ])("起動が終わらないままでも、%sができる", async (_, act) => {
    const { e, release } = await timedOut();
    await act(e);
    await e.a.service.settled();
    release();
    await settle();
    expect(await e.messages()).toEqual([]);
  });

  test("打ち切ったあとに起動が失敗しても受け止め、ログは種類だけ", async () => {
    const { e, release } = await timedOut();
    e.env.cli.failStart(new TypeError(`起動できません ${text} ${peerName}`));
    release();
    await settle();
    expect(logs.flatMap((l) => l.mock.calls)).toContainEqual([expect.any(String), { err: "TypeError" }]);
    e.env.cli.failStart(undefined);
    expect(await e.send()).toBe("accepted");
  });

  test("切れたと分からないまま接続が置き換わったら、前の接続の文は記録せず、同じ ID の busy のあとも届かない", async () => {
    const e = await setup();
    const release = e.env.cli.holdStart();
    await e.post();
    // 相手の側だけが切れて、つなぎ直す
    const old = e.link();
    old.dialed.other = undefined;
    old.dialed.close();
    await clock.advance(5_000);
    expect(e.link()).not.toBe(old);
    expect(old.accepted.isClosed).toBe(true);
    const again = await e.post();
    await clock.advance(500);
    expect(again.answer()).toBe("busy");

    release();
    await settle();
    expect(await e.messages()).toEqual([]);
    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toHaveLength(1);
  });

  test("前の頼みに待たされた分だけ、打ち切りまでの残りは短い", async () => {
    const e = await setup();
    const append = e.env.tl.append.bind(e.env.tl);
    const g = gated(append);
    let messages = 0;
    // 宛先の 2 通目の記録の保存だけを止める(リードへの写しは数えない)
    const mine = (id: agent.ID) => id.toString() === e.env.id.toString();
    e.env.tl.append = (id, ev) =>
      mine(id) && ev.kind === "message" && ++messages === 2 ? g.held(id, ev) : append(id, ev);
    const release = e.env.cli.holdStart();
    await e.post("s1");
    const second = await e.post("s2");
    await clock.advance(15_000);
    release();
    await settle();
    // 次に答えるまでの間隔をあけたあとで、2 通目を始める
    await clock.advance(500);
    expect(g.state.waiting).toBe(1);

    await clock.advance(4_499);
    expect(second.answer()).toBeUndefined();
    await clock.advance(1);
    expect(second.answer()).toBe("uncertain");
    g.open();
    await settle();
  });

  test("処理が先に終われば、打ち切りの時計は残らない", async () => {
    const e = await setup();
    const before = clock.pending;
    expect(await e.send()).toBe("accepted");
    await clock.advance(5_000);
    expect(clock.pending).toBeLessThanOrEqual(before);
  });
});

describe("Codex のリードへの写し", () => {
  // リードだけを Codex にする。宛先は Claude のまま
  async function codexLead() {
    const e = await setup();
    const def = settings.defaultAISettings;
    e.env.setAI(settings.newAISettings({ ...def, openai: { ...def.openai, enabled: true } }));
    const t = await e.env.store.findByAgent(e.env.id);
    const lead = t.lead?.id;
    if (lead === undefined) throw new Error("リードがいない");
    const openai = new model.Choice({ ai: "openai", model: undefined, effort: "" });
    await e.env.store.update(t.id, (cur) => cur.choose(lead, openai));
    return { ...e, lead };
  }
  const copy = `［別の PC の利用者 → tsumugi］${text}`;

  test("別の PC から届いたと分かる形で届く", async () => {
    const e = await codexLead();
    expect(await e.send()).toBe("accepted");
    await settle();
    expect(e.env.codex.last().sent()).toEqual([copy]);
  });

  test("起動できずに溜めた写しも、次の起動で同じ形で流れる", async () => {
    const e = await codexLead();
    e.env.codex.failStart(new Error("起動できない"));
    expect(await e.send()).toBe("accepted");
    await settle();
    expect((await e.env.box.list(e.lead)).map((ev) => timeline.prompt(ev))).toEqual([copy]);
  });
});

describe("Codex のエージェントへの送信", () => {
  // 宛先だけを Codex にする。リードは Claude のまま
  async function codexSetup(enabled = true) {
    const e = await setup();
    const def = settings.defaultAISettings;
    e.env.setAI(settings.newAISettings({ ...def, openai: { ...def.openai, enabled } }));
    const t = await e.env.store.findByAgent(e.env.id);
    const openai = new model.Choice({ ai: "openai", model: undefined, effort: "" });
    await e.env.store.update(t.id, (cur) => cur.choose(e.env.id, openai));
    return e;
  }

  test("停止中は起動して渡し、受け付けたと返す", async () => {
    const e = await codexSetup();
    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toMatchObject([{ role: "user", text, via: peerName }]);
    expect(e.env.codex.processes()[0]?.sent()).toEqual([text]);
  });

  test("対応待ちは受け付け、状態は対応待ちのままで、確認に答えない", async () => {
    const e = await codexSetup();
    expect(await e.send("s0")).toBe("accepted");
    e.env.codex.last().emit(permissionEvent("r1"));
    await waitStatus(e.env, "waiting");

    expect(await e.send()).toBe("accepted");
    expect(e.env.codex.last().sent()).toEqual([text, text]);
    expect(e.env.m.status(e.env.id)).toBe("waiting");
    expect((await permissionItem(e.env, "r1")).permission).toBe("pending");
    expect(e.env.codex.last().responses()).toEqual([]);
  });

  test("起動が 20 秒で終わらなければ busy。終わっても記録せず停止中に戻り、同じ ID の送り直しが届く", async () => {
    const e = await codexSetup();
    const release = e.env.codex.holdStart();
    const sending = await e.post();
    await clock.advance(20_000);
    expect(sending.answer()).toBe("busy");
    release();
    await settle();
    expect(await e.messages()).toEqual([]);
    expect(e.env.codex.processes()[0]?.sent()).toEqual([]);
    expect(e.env.m.status(e.env.id)).toBe("stopped");

    expect(await e.send()).toBe("accepted");
    expect(await e.messages()).toHaveLength(1);
    expect(e.env.codex.last().sent()).toEqual([text]);
  });

  test("Codex がオフなら断り、起動も記録もしない", async () => {
    const e = await codexSetup(false);
    expect(await e.send()).toBe("unavailable");
    expect(e.env.codex.starts()).toEqual([]);
    expect(e.env.cli.starts()).toEqual([]);
    expect(await e.messages()).toEqual([]);
  });
});
