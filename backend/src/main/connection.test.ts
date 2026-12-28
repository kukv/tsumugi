import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { settle } from "../app/apptest/settle";
import * as attentiontest from "../app/attention/attentiontest/fake";
import { Publishers } from "../app/events";
import * as tasktest from "../app/task/tasktest/fake";
import type * as agent from "../domain/agent/agent";
import type * as task from "../domain/task/task";
import * as timelinetest from "../timelinetest/timelinetest";
import { Connection } from "./connection";
import { errorMarshaler } from "./errors";
import { newEnv, soloTask, stopLive } from "./helpers.test";
import type { Messages, Send } from "./publisher";
import { coreHandlers } from "./rpc";

// start の前と、上限まで待って閉じるときの警告で、テストの出力を汚さないように止める
let warned: Mock<typeof console.warn>;
beforeEach(() => {
  warned = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  warned.mockRestore();
  await stopLive();
});

type Sent = { name: keyof Messages; payload: unknown };

// screen は接続 1 つ分の画面の偽物。送られたもの、通知とバッジの呼び出し、閉じたと知らされた回数を残す。
function screen(tk: task.Task, events: Publishers) {
  const env = newEnv([], [tk], []);
  const tasks = new tasktest.Repository();
  tasks.items = [tk];
  const marshal = errorMarshaler(env.deps.settings);
  const sent: Sent[] = [];
  const log = new attentiontest.Log();
  const badge = new attentiontest.Badge(log);
  const send: Send = (name, payload) => {
    sent.push({ name, payload });
  };
  let closed = 0;
  const c = new Connection({
    client: { send, focused: () => true, notifier: new attentiontest.Notifier(log), badge },
    tasks,
    events,
    waiting: [],
    shared: coreHandlers(env.s, marshal),
    marshal,
    closing: () => false,
    onClose: () => {
      closed++;
    },
    closeTimeoutMs: 50,
  });
  return { c, sent, log, badge, closed: () => closed };
}

function ask(events: Publishers, id: agent.ID, requestID: string): void {
  events.publish({
    type: "AgentEventAppended",
    agent: id,
    event: timelinetest.event({ kind: "permission_request", requestID, toolName: "Bash" }),
  });
}

// notified は通知した確認の ID を返す。
function notified(log: attentiontest.Log): string[] {
  return log.all().flatMap((c) => (c.method === "Notify" ? [c.notice.request.requestID] : []));
}

function counts(log: attentiontest.Log): number[] {
  return log.all().flatMap((c) => (c.method === "SetCount" ? [c.count] : []));
}

function pair() {
  const { tk, a: ag } = soloTask();
  const events = new Publishers();
  return { tk, ag, events, a: screen(tk, events), b: screen(tk, events) };
}

describe("Connection", () => {
  test("イベントは両方の画面に届く", async () => {
    const { tk, events, a, b } = pair();
    a.c.start();
    b.c.start();
    events.publish({ type: "TaskChanged", task: tk.id });
    const want: Sent[] = [{ name: "taskChanged", payload: { taskId: tk.id.toString() } }];
    expect(a.sent).toEqual(want);
    expect(b.sent).toEqual(want);
    await Promise.all([a.c.close(), b.c.close()]);
  });

  test("見ている会話の確認は、見ている接続でだけ通知しない", async () => {
    const { ag, events, a, b } = pair();
    a.c.start();
    b.c.start();
    expect(await a.c.handlers.setViewing({ agentId: ag.id.toString() })).toEqual({ ok: true, value: undefined });
    ask(events, ag.id, "r1");
    await a.log.waitFor(1, 1000);
    await b.log.waitFor(2, 1000);
    await settle();
    expect([counts(a.log), notified(a.log)]).toEqual([[1], []]);
    expect([counts(b.log), notified(b.log)]).toEqual([[1], ["r1"]]);
    await Promise.all([a.c.close(), b.c.close()]);
  });

  test("片方を閉じても、もう片方には届き続ける", async () => {
    const { ag, events, a, b } = pair();
    a.c.start();
    b.c.start();
    await a.c.close();
    ask(events, ag.id, "r1");
    await b.log.waitFor(2, 1000);
    await settle();
    expect(a.sent).toEqual([]);
    expect(a.log.all()).toEqual([]);
    expect(b.sent).toEqual([
      { name: "agentEvent", payload: { agentId: ag.id.toString(), kind: "permission_request" } },
    ]);
    expect(notified(b.log)).toEqual(["r1"]);
    await b.c.close();
  });

  test("start の前のイベントは画面に送らない", async () => {
    const { tk, events, a } = pair();
    events.publish({ type: "TaskChanged", task: tk.id });
    a.c.start();
    expect(a.sent).toEqual([]);
    events.publish({ type: "TaskChanged", task: tk.id });
    expect(a.sent).toHaveLength(1);
    await a.c.close();
  });

  test("close は 2 度呼んでも 1 回だけ片づける", async () => {
    const { a } = pair();
    a.c.start();
    const first = a.c.close();
    expect(a.c.close()).toBe(first);
    await first;
    await a.c.close();
    expect(a.closed()).toBe(1);
  });

  // 見張りを閉じているあいだのイベントは、まだ画面に届く
  test("close は、見張りを閉じてから送り先を外す", async () => {
    const { tk, ag, events, a } = pair();
    const block = Promise.withResolvers<void>();
    a.badge.block = block.promise;
    a.c.start();
    ask(events, ag.id, "r1");
    await a.log.waitFor(1, 1000); // setCount の中で止まっている
    const closing = a.c.close();
    events.publish({ type: "TaskChanged", task: tk.id });
    expect(a.sent.map((s) => s.name)).toEqual(["agentEvent", "taskChanged"]);
    block.resolve();
    await closing;
    events.publish({ type: "TaskChanged", task: tk.id });
    expect(a.sent).toHaveLength(2);
  });

  test("片方の見張りが詰まっても、もう片方は閉じられる", async () => {
    const { ag, events, a, b } = pair();
    a.badge.block = new Promise<void>(() => {});
    a.c.start();
    b.c.start();
    ask(events, ag.id, "r1");
    await a.log.waitFor(1, 1000);
    const order: string[] = [];
    await Promise.all([a.c.close().then(() => order.push("a")), b.c.close().then(() => order.push("b"))]);
    // 詰まった a も、上限で閉じる
    expect(order).toEqual(["b", "a"]);
    expect(warned).toHaveBeenCalledWith("返事待ちの見張りが止まらないまま終了します");
  });
});

// 見ている会話の確認は通知しない。空の ID は「見ている会話なし」なので、また通知する
describe("setViewing は見ている会話を通知から外す", () => {
  test("見ている会話の確認は通知せず、壊れた ID は断り、空の ID にするとまた通知する", async () => {
    const { ag, events, a } = pair();
    a.c.start();
    // step は確認を 1 つ出し、見張りが calls 回目の呼び出しまで済ませるのを待つ
    const step = async (requestID: string, calls: number): Promise<void> => {
      ask(events, ag.id, requestID);
      await a.log.waitFor(calls, 1000);
      await settle();
    };

    await a.c.handlers.setViewing({ agentId: ag.id.toString() });
    await step("r1", 1);
    // 壊れた ID は断り、見ている会話は変えない
    const got = await a.c.handlers.setViewing({ agentId: "x" });
    expect(got.ok ? "" : got.error.code).toBe("validation");
    await step("r2", 2);
    await a.c.handlers.setViewing({ agentId: "" });
    await step("r3", 4);

    expect(notified(a.log)).toEqual(["r3"]);
    await a.c.close();
  });
});
