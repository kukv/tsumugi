import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { ConflictError, ValidationError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { settle } from "../apptest/settle";
import { Exchange, type Sending } from "./exchange";
import { Refused } from "./inbox";
import { FakeCatalog, FakeClock, Gate } from "./remotetest/fake";

const notConnected = "いまの状態ではできません: 相手の PC とつながっていません";
const unsupported = "いまの状態ではできません: 相手の tsumugi では使えません";
const noReply = "いまの状態ではできません: 相手の PC から返事がありません";
const unreadable = "いまの状態ではできません: 相手の PC で読み込めませんでした";
const payload = "届いた中身の目印";

let warned: Mock<typeof console.warn>;
beforeEach(() => {
  warned = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  expect(Bun.inspect(warned.mock.calls, { depth: Infinity })).not.toContain(payload);
  warned.mockRestore();
});

const both: readonly remote.Operation[] = ["tasks", "timeline"];

// theirs は相手の hello の操作、own はこの PC の操作
function setup(theirs: readonly remote.Operation[] = both, own: readonly remote.Operation[] = both) {
  const clock = new FakeClock();
  const catalog = new FakeCatalog();
  const sent: remote.Message[] = [];
  const changed = { count: 0 };
  // 会話が変わったと伝えられたエージェント
  const conversations: string[] = [];
  // 届いた送信と、その答え(reason があれば断る。gate があれば決まるまで返さない)
  const accepted: Sending[] = [];
  const accepting: { reason?: remote.RefusedReason; gate?: Gate } = {};
  const exchange = new Exchange(
    {
      send: (m) => sent.push(m),
      after: clock.after,
      catalog,
      now: clock.now,
      accept: async (s) => {
        accepted.push(s);
        await accepting.gate?.opened;
        if (accepting.reason !== undefined) throw new Refused(accepting.reason);
      },
      onChanged: () => changed.count++,
      onTimelineChanged: (agent) => conversations.push(agent),
    },
    own,
    theirs,
  );
  return { clock, catalog, sent, changed, conversations, accepted, accepting, exchange };
}

type Env = ReturnType<typeof setup>;

// 頼む。結果は done で待つ(先に失敗しても、拾い忘れにしない)。
async function ask(e: Env) {
  const done = e.exchange.tasks();
  done.catch(() => {});
  await settle();
  return { done };
}

const list = (title: string): remote.SharedWorkspace[] => [{ title, tasks: [] }];

function reply(e: Env, id: number, body = remote.formatTasks(list("work")), last = true): void {
  e.exchange.receive({ type: "response", id, body, last });
}

async function fails(p: Promise<unknown>, message: string): Promise<void> {
  const e = await p.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(ConflictError);
  expect((e as Error).message).toBe(message);
  expect((e as Error).cause).toBeUndefined();
}

describe("頼む側", () => {
  test("1 件ずつ順に頼み、id は 1 から増える", async () => {
    const e = setup();
    const first = await ask(e);
    const second = await ask(e);
    expect(e.sent).toEqual([{ type: "request", id: 1, operation: "tasks" }]);

    reply(e, 1, remote.formatTasks(list("1 つ目")));
    await e.clock.advance(750);
    expect(e.sent).toEqual([
      { type: "request", id: 1, operation: "tasks" },
      { type: "request", id: 2, operation: "tasks" },
    ]);
    reply(e, 2, remote.formatTasks(list("2 つ目")));
    expect(await first.done).toEqual(list("1 つ目"));
    expect(await second.done).toEqual(list("2 つ目"));
    await e.clock.advance(750);
    expect(e.clock.pending).toBe(0);
  });

  test("tasks を頼めない相手には、1 通も送らずに断る", async () => {
    const e = setup([]);
    expect(e.exchange.canListTasks).toBe(false);
    await fails(e.exchange.tasks(), unsupported);
    expect(e.sent).toEqual([]);
  });

  test("30 秒何も届かなければ諦め、遅れた返事は次の頼みに混ざらない", async () => {
    const e = setup();
    const first = await ask(e);
    await e.clock.advance(29_999);
    expect(e.clock.pending).toBe(1);
    await e.clock.advance(1);
    await fails(first.done, noReply);
    expect(e.clock.pending).toBe(0);

    const second = await ask(e);
    reply(e, 1, payload, false);
    reply(e, 1);
    e.exchange.receive({ type: "refused", id: 1, reason: "failed" });
    reply(e, 2);
    expect(await second.done).toEqual(list("work"));
  });

  test("1 通届くたびに 30 秒を延ばす", async () => {
    const e = setup();
    const asked = await ask(e);
    for (const c of remote.formatTasks(list("work"))) {
      await e.clock.advance(29_000);
      reply(e, 1, c, false);
    }
    reply(e, 1, "");
    expect(await asked.done).toEqual(list("work"));
  });

  test.each([
    ["unsupported", unsupported],
    ["busy", unreadable],
    ["failed", unreadable],
    ["denied", unreadable],
    ["unavailable", unreadable],
    ["uncertain", unreadable],
  ] as const)("refused の %s は、理由の文で終わる", async (reason, message) => {
    const e = setup();
    const asked = await ask(e);
    e.exchange.receive({ type: "refused", id: 1, reason });
    await fails(asked.done, message);
    await e.clock.advance(750);
    expect(e.clock.pending).toBe(0);
  });

  test.each([
    ["壊れた一覧", [payload]],
    ["上限を超える本文", ["a".repeat(remote.maxBodyLength), "a"]],
    ["続く空の返事", Array<string>(41).fill("")],
  ])("%s は中身を出さずに終わり、次を頼める", async (_, bodies) => {
    const e = setup();
    const asked = await ask(e);
    for (const [i, body] of bodies.entries()) reply(e, 1, body, _ === "壊れた一覧" && i === bodies.length - 1);
    await fails(asked.done, unreadable);
    await e.clock.advance(750);
    expect(e.clock.pending).toBe(0);

    const next = await ask(e);
    reply(e, 2);
    expect(await next.done).toEqual(list("work"));
  });

  test("2,000 件を超える一覧は、理由の分かる文で終わり、次を頼める", async () => {
    const e = setup();
    const asked = await ask(e);
    const tasks = Array.from({ length: 2001 }, (_, i) => ({ id: `t${i}`, title: payload, agents: [] }));
    const parts = remote.split(JSON.stringify([{ title: "work", tasks }]));
    for (const [i, body] of parts.entries()) reply(e, 1, body, i === parts.length - 1);
    await fails(asked.done, "いまの状態ではできません: タスクが多すぎて表示できません");
    await e.clock.advance(750);
    expect(e.clock.pending).toBe(0);

    const next = await ask(e);
    reply(e, 2);
    expect(await next.done).toEqual(list("work"));
  });

  test("閉じると、待っている頼みも順番待ちの頼みもすぐ終わる", async () => {
    const e = setup();
    const first = await ask(e);
    const second = await ask(e);
    e.exchange.close();
    await fails(first.done, notConnected);
    await fails(second.done, notConnected);
    await fails(e.exchange.tasks(), notConnected);
    expect(e.sent).toHaveLength(1);
    expect(e.clock.pending).toBe(0);
  });

  test("changed は tasks のものだけを知らせる", () => {
    const e = setup();
    e.exchange.receive({ type: "changed", operation: "まだ知らないもの" });
    expect(e.changed.count).toBe(0);
    e.exchange.receive({ type: "changed", operation: "tasks" });
    expect(e.changed.count).toBe(1);
  });
});

describe("相手からの変化の知らせ", () => {
  const changed = { type: "changed", operation: "tasks" } as const;

  test("続けて届いても、すぐの 1 回と 1 秒後の 1 回だけ伝える", async () => {
    const e = setup();
    for (let i = 0; i < 50; i++) e.exchange.receive(changed);
    expect(e.changed.count).toBe(1);
    await e.clock.advance(1000);
    expect(e.changed.count).toBe(2);
    await e.clock.advance(5000);
    expect(e.changed.count).toBe(2);
    expect(e.clock.pending).toBe(0);
  });

  test("まとめている間に来た最後の changed は、1 秒後に必ず伝わる", async () => {
    const e = setup();
    e.exchange.receive(changed);
    await e.clock.advance(999);
    e.exchange.receive(changed);
    expect(e.changed.count).toBe(1);
    await e.clock.advance(1);
    expect(e.changed.count).toBe(2);
  });

  test("1 秒の間に何も来なければ伝えず、次はすぐ伝える", async () => {
    const e = setup();
    e.exchange.receive(changed);
    await e.clock.advance(1000);
    expect(e.changed.count).toBe(1);
    expect(e.clock.pending).toBe(0);
    e.exchange.receive(changed);
    expect(e.changed.count).toBe(2);
  });

  test("届き続ける間は 1 秒に 1 回", async () => {
    const e = setup();
    for (let i = 0; i < 30; i++) {
      e.exchange.receive(changed);
      await e.clock.advance(100);
    }
    // 0、1、2、3 秒
    expect(e.changed.count).toBe(4);
  });

  test("閉じたあとは伝えず、タイマーも残さない", async () => {
    const e = setup();
    e.exchange.receive(changed);
    e.exchange.receive(changed);
    e.exchange.close();
    expect(e.clock.pending).toBe(0);
    await e.clock.advance(1000);
    e.exchange.receive(changed);
    expect(e.changed.count).toBe(1);
  });
});

const request = (id: number, operation = "tasks") => ({ type: "request", id, operation }) as const;

describe("答える側", () => {
  test("一覧を分けて順に返し、最後だけ last にする", async () => {
    const e = setup();
    for (let i = 0; i < 200; i++) e.catalog.add(`${i} ${"あ".repeat(90)}`);
    e.exchange.receive(request(7));
    await settle();

    const responses = e.sent.filter((m) => m.type === "response");
    expect(responses).toHaveLength(e.sent.length);
    expect(responses.length).toBeGreaterThan(1);
    expect(responses.map((m) => [m.id, m.last])).toEqual(responses.map((_, i) => [7, i === responses.length - 1]));
    expect(remote.parseTasks(responses.map((m) => m.body).join(""))).toEqual(
      remote.shareTasks(await e.catalog.workspaces(), e.catalog.items, () => "idle"),
    );
  });

  test("知らない operation と agent の無い会話は、答えている途中でもすぐ断る", async () => {
    const e = setup();
    const gate = new Gate();
    e.catalog.gate = gate;
    e.exchange.receive(request(1));
    e.exchange.receive(request(2, "まだ知らないもの"));
    e.exchange.receive(requestTimeline(3, undefined));
    expect(e.sent).toEqual([
      { type: "refused", id: 2, reason: "unsupported" },
      { type: "refused", id: 3, reason: "failed" },
    ]);
    gate.open();
    await settle();
    expect(e.sent.at(-1)).toMatchObject({ type: "response", id: 1, last: true });
    expect(e.catalog.timelineReads).toBe(0);
  });

  test("読めなければ failed で断り、次は答える", async () => {
    const e = setup();
    e.catalog.error = new Error("読めません");
    e.exchange.receive(request(1));
    await settle();
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "failed" }]);
    expect(warned).toHaveBeenCalledWith("相手の PC にタスクの一覧を返せません", { err: "読めません" });

    e.catalog.error = undefined;
    e.exchange.receive(request(2));
    await e.clock.advance(500);
    expect(e.sent.at(-1)).toMatchObject({ type: "response", id: 2 });
  });

  test("80 万字を超える一覧は failed で断り、中身をログに出さない", async () => {
    const e = setup();
    for (let i = 0; i < 3500; i++) e.catalog.add(`${payload}${i} ${"あ".repeat(80)}`);
    e.exchange.receive(request(1));
    await settle();
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "failed" }]);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["読めた", undefined],
    ["読めなかった", new Error("読めません")],
  ])("読んでいる途中に閉じたら、%s あとも何も送らない", async (_, error) => {
    const e = setup();
    const gate = new Gate();
    e.catalog.gate = gate;
    e.catalog.error = error;
    e.exchange.receive(request(1));
    e.exchange.close();
    gate.open();
    await settle();
    expect(e.sent).toEqual([]);
  });
});

describe("変化の知らせ", () => {
  const changed = { type: "changed", operation: "tasks" } as const;
  const changes = (e: Env) => e.sent.filter((m) => m.type === "changed");

  test("一度も頼まれていなければ、何もしない", async () => {
    const e = setup();
    e.exchange.markTasks();
    expect(e.clock.pending).toBe(0);
    await e.clock.advance(1000);
    expect(e.sent).toEqual([]);
  });

  test("1 秒の間に何度呼ばれても 1 通で、次の変化はまた送る", async () => {
    const e = setup();
    e.exchange.receive(request(1));
    await settle();
    for (let i = 0; i < 3; i++) {
      e.exchange.markTasks();
      await e.clock.advance(300);
    }
    expect(changes(e)).toEqual([]);
    await e.clock.advance(100);
    expect(changes(e)).toEqual([changed]);
    expect(e.clock.pending).toBe(0);

    e.exchange.markTasks();
    await e.clock.advance(1000);
    expect(changes(e)).toEqual([changed, changed]);
  });

  test("答えている途中の変化も届く", async () => {
    const e = setup();
    const gate = new Gate();
    e.catalog.gate = gate;
    e.exchange.receive(request(1));
    e.exchange.markTasks();
    await e.clock.advance(1000);
    expect(e.sent).toEqual([changed]);
  });

  test("閉じると知らせを取り消し、そのあとは何もしない", async () => {
    const e = setup();
    e.exchange.receive(request(1));
    await settle();
    e.exchange.markTasks();
    e.exchange.close();
    expect(e.clock.pending).toBe(0);
    const sent = e.sent.length;
    e.exchange.markTasks();
    e.exchange.receive(request(2));
    e.exchange.receive(changed);
    await e.clock.advance(1000);
    expect(e.sent).toHaveLength(sent);
    expect(e.changed.count).toBe(0);
  });
});

const switched = "いまの状態ではできません: 別の会話を開いたので、読み込みをやめました";
const noTask = "いまの状態ではできません: 相手の PC にこのタスクかエージェントはありません";

const conversation = (text: string): remote.SharedTimeline => ({
  omitted: 0,
  items: [{ kind: "error", at: new Date(0), text }],
});

async function open(e: Env, agent: string) {
  const done = e.exchange.timeline(agent);
  done.catch(() => {});
  await settle();
  return { done };
}

const answerTimeline = (e: Env, id: number, text: string) => reply(e, id, remote.formatTimeline(conversation(text)));

const requests = (e: Env) => e.sent.filter((m) => m.type === "request");

describe("会話を頼む側", () => {
  test("会話を頼んで読む", async () => {
    const e = setup();
    expect(e.exchange.canReadTimeline).toBe(true);
    const asked = await open(e, "a1");
    expect(e.sent).toEqual([{ type: "request", id: 1, operation: "timeline", agent: "a1" }]);
    answerTimeline(e, 1, "本文");
    expect(await asked.done).toEqual(conversation("本文"));
  });

  test.each<[string, readonly remote.Operation[], readonly remote.Operation[]]>([
    ["相手", ["tasks"], both],
    ["自分", both, ["tasks"]],
  ])("%sの操作に timeline が無ければ、1 通も頼まない", async (_, theirs, own) => {
    const e = setup(theirs, own);
    expect(e.exchange.canReadTimeline).toBe(false);
    await fails(e.exchange.timeline("a1"), unsupported);
    expect(e.sent).toEqual([]);
  });

  test("自分の操作に tasks が無ければ、一覧も頼まない", async () => {
    const e = setup(both, []);
    expect(e.exchange.canListTasks).toBe(false);
    await fails(e.exchange.tasks(), unsupported);
    expect(e.sent).toEqual([]);
  });

  test("一覧と会話を合わせて 1 件ずつ、始めてから 750 ms あけて頼む", async () => {
    const e = setup();
    const tasks = await ask(e);
    const opened = await open(e, "a1");
    expect(requests(e)).toHaveLength(1);
    // 返事がすぐ来ても、750 ms たつまで次を送らない
    reply(e, 1);
    await e.clock.advance(749);
    expect(requests(e)).toHaveLength(1);
    await e.clock.advance(1);
    expect(requests(e).map((m) => m.operation)).toEqual(["tasks", "timeline"]);
    answerTimeline(e, 2, "本文");
    await tasks.done;
    await opened.done;
    const again = await ask(e);
    expect(requests(e)).toHaveLength(2);
    await e.clock.advance(750);
    expect(requests(e)).toHaveLength(3);
    reply(e, 3);
    await again.done;
  });

  test("750 ms より長く待った返事のあとは、すぐ次を頼む", async () => {
    const e = setup();
    await ask(e);
    await open(e, "a1");
    await e.clock.advance(5000);
    expect(requests(e)).toHaveLength(1);
    reply(e, 1);
    expect(requests(e)).toHaveLength(2);
  });

  test("まだ送っていない会話の頼みは、最後の 1 つだけ残す", async () => {
    const e = setup();
    await ask(e);
    const first = await open(e, "a1");
    const second = await open(e, "a2");
    await fails(first.done, switched);
    const third = await open(e, "a3");
    await fails(second.done, switched);
    reply(e, 1);
    await e.clock.advance(750);
    expect(requests(e).map((m) => m.agent)).toEqual([undefined, "a3"]);
    answerTimeline(e, 2, "本文");
    expect(await third.done).toEqual(conversation("本文"));
  });

  test("差し替えた会話の頼みは、待っていた順のまま送る", async () => {
    const e = setup();
    await ask(e);
    await open(e, "a1");
    await ask(e);
    await open(e, "a2");
    reply(e, 1);
    await e.clock.advance(750);
    expect(requests(e).map((m) => m.agent)).toEqual([undefined, "a2"]);
  });

  test("待っている同じ会話と一覧は、結果を一緒に待つ", async () => {
    const e = setup();
    await open(e, "a0");
    const conversations = [await open(e, "a1"), await open(e, "a1")];
    const lists = [await ask(e), await ask(e)];
    answerTimeline(e, 1, "0");
    await e.clock.advance(750);
    answerTimeline(e, 2, "1");
    await e.clock.advance(750);
    reply(e, 3);
    for (const c of conversations) expect(await c.done).toEqual(conversation("1"));
    for (const l of lists) expect(await l.done).toEqual(list("work"));
    await e.clock.advance(750);
    expect(requests(e)).toHaveLength(3);
  });

  test("送ったあとの同じ会話の頼みは、あらためて頼む", async () => {
    const e = setup();
    const first = await open(e, "a1");
    const second = await open(e, "a1");
    answerTimeline(e, 1, "古い");
    await e.clock.advance(750);
    answerTimeline(e, 2, "新しい");
    expect(await first.done).toEqual(conversation("古い"));
    expect(await second.done).toEqual(conversation("新しい"));
  });

  test("閉じると、待っている頼みもすぐ終わり、タイマーを残さない", async () => {
    const e = setup();
    const asked = [await ask(e), await open(e, "a1"), await ask(e)];
    e.exchange.close();
    for (const a of asked) await fails(a.done, notConnected);
    await fails(e.exchange.timeline("a1"), notConnected);
    expect(requests(e)).toHaveLength(1);
    expect(e.clock.pending).toBe(0);
  });

  test("not_found は、タスクが無いと伝える", async () => {
    const e = setup();
    const asked = await open(e, "a1");
    e.exchange.receive({ type: "refused", id: 1, reason: "not_found" });
    await fails(asked.done, noTask);
  });

  test("壊れた会話は中身を出さずに終わる", async () => {
    const e = setup();
    const asked = await open(e, "a1");
    reply(e, 1, payload);
    await fails(asked.done, unreadable);
  });
});

describe("相手の会話の変化の知らせ", () => {
  const changed = (agent: string) => ({ type: "changed", operation: "timeline", agent }) as const;

  test("最後に頼んだ 1 体の分だけを受ける", async () => {
    const e = setup();
    e.exchange.receive(changed("a1"));
    await open(e, "a1");
    e.exchange.receive(changed("a2"));
    expect(e.conversations).toEqual([]);
    e.exchange.receive(changed("a1"));
    expect(e.conversations).toEqual(["a1"]);
    expect(e.changed.count).toBe(0);
  });

  test("1 秒に 1 回まで伝え、間に届いた分は最後に 1 回伝える", async () => {
    const e = setup();
    await open(e, "a1");
    for (let i = 0; i < 50; i++) e.exchange.receive(changed("a1"));
    expect(e.conversations).toEqual(["a1"]);
    await e.clock.advance(999);
    expect(e.conversations).toHaveLength(1);
    await e.clock.advance(1);
    expect(e.conversations).toEqual(["a1", "a1"]);
    await e.clock.advance(5000);
    expect(e.conversations).toHaveLength(2);
  });

  test("同じ会話を取り直しても、伝えるのは 1 秒に 1 回まで", async () => {
    const e = setup();
    await open(e, "a1");
    for (let i = 0; i < 3; i++) {
      e.exchange.receive(changed("a1"));
      await open(e, "a1");
    }
    e.exchange.receive(changed("a1"));
    expect(e.conversations).toEqual(["a1"]);
    await e.clock.advance(1000);
    expect(e.conversations).toEqual(["a1", "a1"]);
  });

  test("別の会話に移ったら、前の会話のまだ伝えていない分は捨てる", async () => {
    const e = setup();
    await open(e, "a1");
    e.exchange.receive(changed("a1"));
    e.exchange.receive(changed("a1"));
    await open(e, "a2");
    await e.clock.advance(1000);
    expect(e.conversations).toEqual(["a1"]);
    e.exchange.receive(changed("a2"));
    expect(e.conversations).toEqual(["a1", "a2"]);
  });

  test("閉じたあとは伝えず、タイマーも残さない", async () => {
    const e = setup();
    await open(e, "a1");
    e.exchange.receive(changed("a1"));
    e.exchange.receive(changed("a1"));
    e.exchange.close();
    expect(e.clock.pending).toBe(0);
    e.exchange.receive(changed("a1"));
    expect(e.conversations).toEqual(["a1"]);
  });
});

const requestTimeline = (id: number, agent: string | undefined) =>
  ({ type: "request", id, operation: "timeline", agent }) as const;

// 会話を持つエージェントを 1 体足す
function member(e: Env, text = "本文"): string {
  const id = e.catalog.add("タスク").members()[0]?.id.toString() ?? "";
  e.catalog.say(id, text);
  return id;
}

describe("会話を答える側", () => {
  test("会話を分けて順に返し、最後だけ last にする", async () => {
    const e = setup();
    const id = member(e, "あ".repeat(15_000));
    e.catalog.say(id, "い".repeat(15_000));
    e.exchange.receive(requestTimeline(7, id));
    await settle();
    const responses = e.sent.filter((m) => m.type === "response");
    expect(responses).toHaveLength(e.sent.length);
    expect(responses.map((m) => [m.id, m.last])).toEqual([
      [7, false],
      [7, true],
    ]);
    expect(remote.parseTimeline(responses.map((m) => m.body).join("")).items).toHaveLength(2);
  });

  test.each([
    ["アーカイブ済み", true],
    ["知らない", false],
  ])("%sのエージェントは not_found で、記録を読まない", async (_, archived) => {
    const e = setup();
    let id = "none";
    if (archived) {
      id = member(e, payload);
      const t = e.catalog.items[0];
      if (t !== undefined) e.catalog.items[0] = t.archive();
    }
    e.exchange.receive(requestTimeline(1, id));
    await settle();
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "not_found" }]);
    expect(e.catalog.timelineReads).toBe(0);
  });

  test("agent が無ければ failed で、記録を読まない", async () => {
    const e = setup();
    e.exchange.receive(requestTimeline(1, undefined));
    await settle();
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "failed" }]);
    expect(e.catalog.timelineReads).toBe(0);
  });

  test("自分の操作に timeline が無ければ unsupported だけで、記録を読まず、変化も送らない", async () => {
    const e = setup(both, ["tasks"]);
    const id = member(e);
    e.exchange.receive(requestTimeline(1, id));
    e.exchange.markTimeline(id);
    await e.clock.advance(5000);
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "unsupported" }]);
    expect(e.catalog.timelineReads).toBe(0);
  });

  test("自分の操作に tasks が無ければ、一覧の頼みも unsupported", async () => {
    const e = setup(both, []);
    e.exchange.receive(request(1));
    e.exchange.markTasks();
    await e.clock.advance(5000);
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "unsupported" }]);
  });

  test("読めなければ failed で断り、ログに中身を出さない", async () => {
    const e = setup();
    const id = member(e);
    e.catalog.timelineError = new Error(payload);
    e.exchange.receive(requestTimeline(1, id));
    await settle();
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "failed" }]);
    expect(warned).toHaveBeenCalledWith("相手の PC に会話を返せません", { err: "Error" });
  });

  test("会話を読んでいる途中でアーカイブされたら、本文を送らず not_found", async () => {
    const e = setup();
    const id = member(e, payload);
    const gate = new Gate();
    e.catalog.timelineGate = gate;
    e.exchange.receive(requestTimeline(1, id));
    await settle();
    const t = e.catalog.items[0];
    if (t !== undefined) e.catalog.items[0] = t.archive();
    gate.open();
    await settle();
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "not_found" }]);
    // 覚えも消すので、記録が増えても知らせない
    await e.clock.advance(500);
    e.exchange.markTimeline(id);
    expect(e.clock.pending).toBe(0);
  });

  test("タスクを読んでいる間に閉じたら、会話の記録を読まない", async () => {
    const e = setup();
    const id = member(e);
    const gate = new Gate();
    e.catalog.gate = gate;
    e.exchange.receive(requestTimeline(1, id));
    e.exchange.close();
    gate.open();
    await settle();
    expect(e.catalog.timelineReads).toBe(0);
    expect(e.sent).toEqual([]);
  });

  test("読んでいる途中に閉じたら、何も送らない", async () => {
    const e = setup();
    const id = member(e);
    const gate = new Gate();
    e.catalog.timelineGate = gate;
    e.exchange.receive(requestTimeline(1, id));
    await settle();
    e.exchange.markTimeline(id);
    e.exchange.close();
    gate.open();
    await e.clock.advance(5000);
    expect(e.sent).toEqual([]);
    expect(e.clock.pending).toBe(0);
  });
});

describe("会話の変化の知らせ", () => {
  const changes = (e: Env) => e.sent.filter((m) => m.type === "changed");
  const changed = (agent: string) => ({ type: "changed", operation: "timeline", agent }) as const;

  async function watching() {
    const e = setup();
    const a = member(e);
    const b = member(e);
    e.exchange.receive(requestTimeline(1, a));
    // 次の頼みを待たせない時刻まで進める
    await e.clock.advance(500);
    return { e, a, b };
  }

  test("一度も頼まれていなければ、何もしない", () => {
    const e = setup();
    e.exchange.markTimeline(member(e));
    expect(e.clock.pending).toBe(0);
  });

  test("最後に頼まれた 1 体の分だけを、1 秒に 1 通まで送り、最後の変化を落とさない", async () => {
    const { e, a, b } = await watching();
    e.exchange.markTimeline(b);
    expect(e.clock.pending).toBe(0);
    for (let i = 0; i < 3; i++) {
      e.exchange.markTimeline(a);
      await e.clock.advance(300);
    }
    await e.clock.advance(100);
    expect(changes(e)).toEqual([changed(a)]);
    e.exchange.markTimeline(a);
    await e.clock.advance(1000);
    expect(changes(e)).toEqual([changed(a), changed(a)]);
    expect(e.clock.pending).toBe(0);
  });

  test("別の会話に移ったら、前の分のまだ送っていない知らせは捨てる", async () => {
    const { e, a, b } = await watching();
    e.exchange.markTimeline(a);
    e.exchange.receive(requestTimeline(2, b));
    await e.clock.advance(1000);
    expect(changes(e)).toEqual([]);
    e.exchange.markTimeline(a);
    e.exchange.markTimeline(b);
    await e.clock.advance(1000);
    expect(changes(e)).toEqual([changed(b)]);
  });

  test("答えを読んでいる途中の変化も届く", async () => {
    const e = setup();
    const id = member(e);
    e.catalog.timelineGate = new Gate();
    e.exchange.receive(requestTimeline(1, id));
    e.exchange.markTimeline(id);
    await e.clock.advance(1000);
    expect(e.sent).toEqual([changed(id)]);
  });

  test("busy で断った会話も覚え、増えたら知らせる", async () => {
    const e = setup();
    const a = member(e);
    const b = member(e);
    e.catalog.timelineGate = new Gate();
    e.exchange.receive(requestTimeline(1, a));
    await settle();
    for (let id = 2; id <= 5; id++) e.exchange.receive(requestTimeline(id, a));
    e.exchange.receive(requestTimeline(6, b));
    expect(e.sent).toEqual([{ type: "refused", id: 6, reason: "busy" }]);
    e.exchange.markTimeline(b);
    await e.clock.advance(1000);
    expect(changes(e)).toEqual([changed(b)]);
  });

  test("前の頼みの not_found は、busy で断った会話の覚えを消さない", async () => {
    const e = setup();
    const b = member(e);
    const gate = new Gate();
    e.catalog.gate = gate;
    e.exchange.receive(requestTimeline(1, "none"));
    for (let id = 2; id <= 5; id++) e.exchange.receive(requestTimeline(id, "none"));
    e.exchange.receive(requestTimeline(6, b));
    gate.open();
    await settle();
    expect(e.sent.at(-1)).toEqual({ type: "refused", id: 1, reason: "not_found" });
    e.exchange.markTimeline(b);
    await e.clock.advance(1000);
    expect(changes(e)).toEqual([changed(b)]);
  });

  test("not_found だったエージェントの変化は送らない", async () => {
    const e = setup();
    e.exchange.receive(requestTimeline(1, "none"));
    await settle();
    e.exchange.markTimeline("none");
    await e.clock.advance(1000);
    expect(changes(e)).toEqual([]);
  });

  test("閉じると知らせを取り消す", async () => {
    const { e, a } = await watching();
    e.exchange.markTimeline(a);
    e.exchange.close();
    expect(e.clock.pending).toBe(0);
    e.exchange.markTimeline(a);
    expect(e.clock.pending).toBe(0);
  });
});

describe("答える側の間隔", () => {
  // 答え終えた頼みと、busy で断った頼みの id
  const answered = (e: Env) => e.sent.flatMap((m) => (m.type === "response" && m.last ? [m.id] : []));
  const busy = (e: Env) => e.sent.flatMap((m) => (m.type === "refused" && m.reason === "busy" ? [m.id] : []));

  test("0.75 秒ごとに頼むと、どれもすぐ答える", async () => {
    const e = setup();
    for (let id = 1; id <= 5; id++) {
      e.exchange.receive(request(id));
      await settle();
      expect(answered(e).at(-1)).toBe(id);
      await e.clock.advance(750);
    }
  });

  test("一度に 4 件まで詰まって届いても、断らずに届いた順に全部答える", async () => {
    const e = setup();
    const agent = member(e);
    e.exchange.receive(request(1));
    await settle();
    // 直前に答えていて、1 件目もすぐには始められない
    e.exchange.receive(request(2));
    e.exchange.receive(requestTimeline(3, agent));
    e.exchange.receive(request(4));
    e.exchange.receive(requestTimeline(5, agent));
    await e.clock.advance(2500);
    expect(busy(e)).toEqual([]);
    expect(answered(e)).toEqual([1, 2, 3, 4, 5]);
    expect(e.clock.pending).toBe(0);
  });

  test.each<[string, (id: number, agent: string) => ReturnType<typeof request | typeof requestTimeline>]>([
    ["一覧だけ", (id) => request(id)],
    ["会話だけ", (id, agent) => requestTimeline(id, agent)],
    ["交互", (id, agent) => (id % 2 === 0 ? requestTimeline(id, agent) : request(id))],
  ])("%sが続けて届いても、待つのは 4 件までで、読み始めるのは 500 ms に 1 回まで", async (_, make) => {
    const e = setup();
    const agent = member(e);
    const lists = spyOn(e.catalog, "workspaces");
    const reads = () => lists.mock.calls.length + e.catalog.timelineReads;
    const gate = new Gate();
    e.catalog.gate = gate;
    for (let id = 1; id <= 100; id++) e.exchange.receive(make(id, agent));
    // 1 件は答えている途中で、4 件が待つ
    expect(busy(e)).toEqual(Array.from({ length: 95 }, (_, i) => i + 6));
    gate.open();
    // 10 秒の間、10 ms ごとに頼み続ける
    for (let i = 0; i < 1000; i++) {
      e.exchange.receive(make(101 + i, agent));
      await e.clock.advance(10);
    }
    expect(reads()).toBeLessThanOrEqual(10_000 / 500 + 1);
    expect(reads()).toBeGreaterThanOrEqual(10_000 / 500);
  });

  test("答えが 500 ms より長くかかったら、終わってすぐ次を始める", async () => {
    const e = setup();
    const gate = new Gate();
    e.catalog.gate = gate;
    const lists = spyOn(e.catalog, "workspaces");
    e.exchange.receive(request(1));
    e.exchange.receive(request(2));
    await e.clock.advance(800);
    // 同時に答えるのは 1 件だけ
    expect(lists).toHaveBeenCalledTimes(1);
    expect(e.sent).toEqual([]);
    gate.open();
    await settle();
    expect(answered(e)).toEqual([1, 2]);
  });

  test("答えがすぐ終わっても、次は 500 ms たってから始める", async () => {
    const e = setup();
    e.exchange.receive(request(1));
    e.exchange.receive(request(2));
    await e.clock.advance(499);
    expect(answered(e)).toEqual([1]);
    await e.clock.advance(1);
    expect(answered(e)).toEqual([1, 2]);
  });

  test("待っている間に閉じると、読まず、何も送らず、タイマーを残さない", async () => {
    const e = setup();
    const agent = member(e);
    e.exchange.receive(request(1));
    await settle();
    const lists = spyOn(e.catalog, "workspaces");
    e.exchange.receive(request(2));
    e.exchange.receive(requestTimeline(3, agent));
    const sent = e.sent.length;
    e.exchange.close();
    expect(e.clock.pending).toBe(0);
    await e.clock.advance(5000);
    expect(lists).not.toHaveBeenCalled();
    expect(e.catalog.timelineReads).toBe(0);
    expect(e.sent).toHaveLength(sent);
  });

  test.each(["一覧", "会話"])("%sを読んでいる途中に閉じたら、待っている分は読まない", async (kind) => {
    const e = setup();
    const agent = member(e);
    const gate = new Gate();
    e.catalog.gate = gate;
    const make = (id: number) => (kind === "一覧" ? request(id) : requestTimeline(id, agent));
    // どちらの頼みも、読み始めは tasks
    const tasks = spyOn(e.catalog, "tasks");
    for (let id = 1; id <= 5; id++) e.exchange.receive(make(id));
    // 間隔があいたあとで閉じる
    await e.clock.advance(500);
    expect(tasks).toHaveBeenCalledTimes(1);
    e.exchange.close();
    gate.open();
    await e.clock.advance(5000);
    expect(tasks).toHaveBeenCalledTimes(1);
    expect(e.catalog.timelineReads).toBe(0);
    expect(e.sent).toEqual([]);
    expect(e.clock.pending).toBe(0);
  });

  test("一覧の頼みを待たせている間の変化も知らせる", async () => {
    const e = setup();
    const agent = member(e);
    e.catalog.timelineGate = new Gate();
    e.exchange.receive(requestTimeline(1, agent));
    e.exchange.receive(request(2));
    e.exchange.markTasks();
    await e.clock.advance(1000);
    expect(e.sent).toEqual([{ type: "changed", operation: "tasks" }]);
  });

  test("待っている間に別の会話を頼まれたら、最後に頼まれた会話の変化だけを送る", async () => {
    const e = setup();
    const agents = [member(e), member(e), member(e)];
    for (const [i, agent] of agents.entries()) e.exchange.receive(requestTimeline(i + 1, agent));
    for (const agent of agents) e.exchange.markTimeline(agent);
    await e.clock.advance(2000);
    expect(e.sent.filter((m) => m.type === "changed")).toEqual([
      { type: "changed", operation: "timeline", agent: agents[2] },
    ]);
  });

  test("読み込みに失敗しても、待っている次の頼みに答える", async () => {
    const e = setup();
    e.catalog.error = new Error("読めません");
    e.exchange.receive(request(1));
    e.exchange.receive(request(2));
    await settle();
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "failed" }]);
    e.catalog.error = undefined;
    await e.clock.advance(500);
    expect(answered(e)).toEqual([2]);
  });
});

const withSend: readonly remote.Operation[] = ["tasks", "timeline", "send"];
const stillSending = "いまの状態ではできません: 前の送信の結果を待っています";

const sendable = () => setup(withSend, withSend);

async function post(e: Env, text = payload, sendId = "s1", agent = "a1") {
  const done = e.exchange.send(agent, text, sendId);
  done.catch(() => {});
  await settle();
  return { done };
}

const posted = (id: number) =>
  ({ type: "request", id, operation: "send", agent: "a1", text: payload, sendId: "s1" }) as const;

const accept = (e: Env, id: number) => reply(e, id, "{}");

describe("送る頼み", () => {
  test("文と送信の ID を 1 回だけ頼み、受け付けられたら sent", async () => {
    const e = sendable();
    expect(e.exchange.canSend).toBe(true);
    const sending = await post(e);
    expect(e.sent).toEqual([posted(1)]);
    accept(e, 1);
    expect(await sending.done).toBe("sent");
    await e.clock.advance(30_000);
    expect(e.sent).toHaveLength(1);
    expect(e.clock.pending).toBe(0);
  });

  test("受け付けの返事は、本文の中身を見ない", async () => {
    const e = sendable();
    const sending = await post(e);
    reply(e, 1, payload, false);
    reply(e, 1, payload);
    expect(await sending.done).toBe("sent");
  });

  test.each<[string, readonly remote.Operation[], readonly remote.Operation[]]>([
    ["相手", both, withSend],
    ["自分", withSend, both],
  ])("%sの操作に send が無ければ、1 通も頼まない", async (_, theirs, own) => {
    const e = setup(theirs, own);
    expect(e.exchange.canSend).toBe(false);
    await fails(e.exchange.send("a1", payload, "s1"), unsupported);
    expect(e.sent).toEqual([]);
  });

  test.each([
    ["10,001 文字", "a".repeat(10_001), "s1"],
    ["空白だけの文", " \n\u3000", "s1"],
    ["ID の無い送信", payload, ""],
  ])("%s は、送る前に断る", async (_, text, sendId) => {
    const e = sendable();
    await expect(e.exchange.send("a1", text, sendId)).rejects.toThrow(ValidationError);
    expect(e.sent).toEqual([]);
  });

  test("閉じたあとの送信は、つながっていないと断る", async () => {
    const e = sendable();
    e.exchange.close();
    await fails(e.exchange.send("a1", payload, "s1"), notConnected);
    expect(e.sent).toEqual([]);
  });

  test("送る前に閉じたら、つながっていないと断る", async () => {
    const e = sendable();
    await ask(e);
    const sending = await post(e);
    e.exchange.close();
    await fails(sending.done, notConnected);
    expect(e.sent).toHaveLength(1);
  });

  test.each<[string, (e: Env) => void | Promise<void>]>([
    ["閉じた", (e) => e.exchange.close()],
    ["30 秒返事が無い", (e) => e.clock.advance(30_000)],
    ["相手が uncertain で断った", (e) => e.exchange.receive({ type: "refused", id: 1, reason: "uncertain" })],
    ["返事が大きすぎる", (e) => reply(e, 1, "a".repeat(remote.maxBodyLength + 1))],
  ])("頼んだあとに%sら、unknown", async (_, lose) => {
    const e = sendable();
    const sending = await post(e);
    await lose(e);
    expect(await sending.done).toBe("unknown");
    await e.clock.advance(60_000);
    expect(e.sent).toEqual([posted(1)]);
  });

  test("29.999 秒では諦めない", async () => {
    const e = sendable();
    const sending = await post(e);
    await e.clock.advance(29_999);
    accept(e, 1);
    expect(await sending.done).toBe("sent");
  });

  const notAllowed =
    "いまの状態ではできません: 相手の PC で送信が許可されていません。相手の PC の「リモート接続」で許可してください";

  test.each([
    ["unsupported", unsupported],
    ["not_found", noTask],
    ["busy", "いまの状態ではできません: 相手の PC が混み合っています。少し待って、もう一度送信してください"],
    ["denied", notAllowed],
    ["unavailable", "いまの状態ではできません: 相手の PC のこのエージェントには送信できません"],
    ["failed", "いまの状態ではできません: 相手の PC で受け付けられませんでした"],
  ] as const)("refused の %s は、理由の文で断る", async (reason, message) => {
    const e = sendable();
    const sending = await post(e);
    e.exchange.receive({ type: "refused", id: 1, reason });
    await fails(sending.done, message);
    await e.clock.advance(60_000);
    expect(e.sent).toEqual([posted(1)]);
    expect(e.clock.pending).toBe(0);
  });

  test.each([
    ["返事待ち", false],
    ["送る前", true],
  ])("前の送信が%sの間は 2 件目を断り、前の送信は変えない", async (_, queued) => {
    const e = sendable();
    if (queued) await ask(e);
    const first = await post(e);
    await fails(e.exchange.send("a1", payload, "s2"), stillSending);
    if (queued) {
      reply(e, 1);
      await e.clock.advance(750);
    }
    const id = queued ? 2 : 1;
    expect(e.sent.at(-1)).toEqual(posted(id));
    await fails(e.exchange.send("a1", payload, "s2"), stillSending);
    accept(e, id);
    expect(await first.done).toBe("sent");
    expect(e.sent).toHaveLength(id);

    const next = await post(e, payload, "s2");
    await e.clock.advance(750);
    accept(e, id + 1);
    expect(await next.done).toBe("sent");
  });

  test("待っている一覧と会話の前に送る。返事待ちの頼みと間隔は待つ", async () => {
    const e = sendable();
    const listing = await ask(e);
    const reading = await open(e, "a1");
    const sending = await post(e);
    expect(e.sent).toHaveLength(1);
    reply(e, 1);
    await listing.done;
    await e.clock.advance(749);
    expect(e.sent).toHaveLength(1);
    await e.clock.advance(1);
    expect(e.sent.at(-1)).toEqual(posted(2));

    accept(e, 2);
    expect(await sending.done).toBe("sent");
    await e.clock.advance(750);
    expect(e.sent.at(-1)).toMatchObject({ id: 3, operation: "timeline" });
    answerTimeline(e, 3, "本文");
    expect(await reading.done).toEqual(conversation("本文"));
  });

  test("一覧と会話を頼み直しても、送信は置き換わらない", async () => {
    const e = sendable();
    await ask(e);
    const sending = await post(e);
    await ask(e);
    await ask(e);
    await open(e, "a1");
    const old = await open(e, "a2");
    await open(e, "a3");
    await fails(old.done, switched);
    reply(e, 1);
    await e.clock.advance(750);
    accept(e, 2);
    expect(await sending.done).toBe("sent");
    await e.clock.advance(5_000);
    expect(requests(e).filter((m) => m.operation === "send")).toEqual([posted(2)]);
  });
});

describe("送る頼みに答える側", () => {
  const answering = () => setup(withSend, withSend);
  const ok = (id: number) => ({ type: "response", id, body: "{}", last: true }) as const;

  test("この版が send を許していなければ unsupported", async () => {
    const e = setup(withSend, both);
    e.exchange.receive(posted(1));
    await settle();
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "unsupported" }]);
    expect(e.accepted).toEqual([]);
  });

  test("受け付けたら {} の response を 1 通返す。届いた時刻を渡す", async () => {
    const e = answering();
    const at = e.clock.now();
    e.exchange.receive(posted(1));
    await settle();
    expect(e.sent).toEqual([ok(1)]);
    expect(e.accepted).toMatchObject([{ agent: "a1", text: payload, sendId: "s1", receivedAt: at }]);
  });

  test("届いた時刻を指定して渡した頼みは、その時刻を持つ", async () => {
    const e = answering();
    const at = e.clock.now();
    await e.clock.advance(5_000);
    e.exchange.receive(posted(1), at);
    await settle();
    expect(e.accepted[0]?.receivedAt).toEqual(at);
  });

  test("待たせた頼みも、届いた時刻を持つ", async () => {
    const e = answering();
    e.exchange.receive(request(1));
    const at = e.clock.now();
    e.exchange.receive(posted(2));
    await e.clock.advance(500);
    expect(e.accepted[0]?.receivedAt).toEqual(at);
  });

  test.each(["denied", "unavailable", "uncertain", "busy", "failed", "not_found"] as const)(
    "%s で断る",
    async (reason) => {
      const e = answering();
      e.accepting.reason = reason;
      e.exchange.receive(posted(1));
      await settle();
      expect(e.sent).toEqual([{ type: "refused", id: 1, reason }]);
    },
  );

  test.each<[string, Partial<Record<"agent" | "text" | "sendId", string | undefined>>]>([
    ["agent が無い", { agent: undefined }],
    ["文が無い", { text: undefined }],
    ["ID が無い", { sendId: undefined }],
    ["空白だけの文", { text: " " }],
    ["10,001 文字", { text: "a".repeat(10_001) }],
    ["65 文字の ID", { sendId: "s".repeat(65) }],
  ])("%s送信は failed で、受け付けない", async (_, over) => {
    const e = answering();
    e.exchange.receive({ ...posted(1), ...over });
    await settle();
    expect(e.sent).toEqual([{ type: "refused", id: 1, reason: "failed" }]);
    expect(e.accepted).toEqual([]);
  });

  // ID の覚えを知らないので、届いていないと言い切れない
  test("待っている頼みが 4 件あれば uncertain", async () => {
    const e = answering();
    for (let id = 1; id <= 5; id++) e.exchange.receive(request(id));
    e.exchange.receive(posted(6));
    expect(e.sent.at(-1)).toEqual({ type: "refused", id: 6, reason: "uncertain" });
    await e.clock.advance(5_000);
    expect(e.accepted).toEqual([]);
  });

  test("受け付ける間に閉じたら何も送らず、closed が真になる", async () => {
    const e = answering();
    e.accepting.gate = new Gate();
    e.exchange.receive(posted(1));
    await settle();
    expect(e.accepted[0]?.closed()).toBe(false);
    e.exchange.close();
    expect(e.accepted[0]?.closed()).toBe(true);
    e.accepting.gate.open();
    await settle();
    expect(e.sent).toEqual([]);
  });

  test("閉じたあとは、待たせた送信を受け付けない", async () => {
    const e = answering();
    e.exchange.receive(request(1));
    e.exchange.receive(posted(2));
    e.exchange.close();
    await e.clock.advance(5_000);
    expect(e.accepted).toEqual([]);
  });
});
