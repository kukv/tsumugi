import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { ConflictError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { settle } from "../apptest/settle";
import { Exchange } from "./exchange";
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

function setup(operations: readonly remote.Operation[] = remote.operations) {
  const clock = new FakeClock();
  const catalog = new FakeCatalog();
  const sent: remote.Message[] = [];
  const changed = { count: 0 };
  const exchange = new Exchange(
    { send: (m) => sent.push(m), after: clock.after, catalog, onChanged: () => changed.count++ },
    operations,
  );
  return { clock, catalog, sent, changed, exchange };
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
    await settle();
    expect(e.sent).toEqual([
      { type: "request", id: 1, operation: "tasks" },
      { type: "request", id: 2, operation: "tasks" },
    ]);
    reply(e, 2, remote.formatTasks(list("2 つ目")));
    expect(await first.done).toEqual(list("1 つ目"));
    expect(await second.done).toEqual(list("2 つ目"));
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
  ] as const)("refused の %s は、理由の文で終わる", async (reason, message) => {
    const e = setup();
    const asked = await ask(e);
    e.exchange.receive({ type: "refused", id: 1, reason });
    await fails(asked.done, message);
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

  test("知らない operation は unsupported、答えている途中の request は busy で断る", async () => {
    const e = setup();
    const gate = new Gate();
    e.catalog.gate = gate;
    e.exchange.receive(request(1));
    e.exchange.receive(request(2));
    e.exchange.receive(request(3, "まだ知らないもの"));
    expect(e.sent).toEqual([
      { type: "refused", id: 2, reason: "busy" },
      { type: "refused", id: 3, reason: "unsupported" },
    ]);
    gate.open();
    await settle();
    expect(e.sent.at(-1)).toMatchObject({ type: "response", id: 1, last: true });
    // 答え終えたら、次を受ける
    e.exchange.receive(request(4));
    await settle();
    expect(e.sent.at(-1)).toMatchObject({ type: "response", id: 4 });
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
    await settle();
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
