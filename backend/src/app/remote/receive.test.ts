// 相手から届いた 1 通を受ける側。本物の Service、Manager、OrchestrationService をつなぎ、相手の通信は 1 行ずつ送る。
import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as remote from "../../domain/remote/remote";
import * as task from "../../domain/task/task";
import type * as timeline from "../../domain/timeline/timeline";
import { Recorder } from "../apptest/recorder";
import { settle } from "../apptest/settle";
import { Service as Orchestration } from "../orchestration/service";
import { type Env, newEnv, turnEnd, waitStatus } from "../session/helpers.test";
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
    // リードには、手元の送信と同じ写しが届く
    await settle();
    expect(e.env.cli.processes()[1]?.sent()).toEqual([`［利用者 → tsumugi］${text}`]);
  });

  test("表示の向きを変える文字と、改行とタブ以外の制御文字を除いてから記録して渡す", async () => {
    const e = await setup();
    expect(await e.send("s1", { text: "a\u202eb\u0007c\r\n\td\u2066e" })).toBe("accepted");
    expect((await e.messages())[0]?.text).toBe("abc\n\tde");
    expect(e.delivered()).toEqual(["abc\n\tde"]);
  });

  test("除いたあとに空白だけなら failed で、起動しない", async () => {
    const e = await setup();
    expect(await e.send("s1", { text: "\u202e \u0007" })).toBe("failed");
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
    await e.env.store.update(t.id, (cur) => task.closeAgent(cur, e.env.id));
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
    await clock.advance(20_000);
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
