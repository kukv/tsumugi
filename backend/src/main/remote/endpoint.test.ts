import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import { Publishers } from "../../app/events";
import * as tasktest from "../../app/task/tasktest/fake";
import * as timelinetest from "../../timelinetest/timelinetest";
import { Connection } from "../connection";
import { errorMarshaler } from "../errors";
import { newEnv, soloTask, stopLive } from "../helpers.test";
import { coreHandlers } from "../rpc";
import { coreEndpoint } from "./endpoint";

// 上限まで待って閉じるときの警告で、テストの出力を汚さないように止める
let warned: Mock<typeof console.warn>;
beforeEach(() => {
  warned = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  warned.mockRestore();
  await stopLive();
});

function open() {
  const { tk, a: ag } = soloTask();
  const env = newEnv([], [tk], []);
  const tasks = new tasktest.Repository();
  tasks.items = [tk];
  const events = new Publishers();
  const marshal = errorMarshaler(env.deps.settings);
  const pushed: { name: string; payload: unknown }[] = [];
  const noticed = Promise.withResolvers<void>();
  const endpoint = coreEndpoint({
    connect: (client) =>
      new Connection({
        client,
        tasks,
        events,
        waiting: [],
        shared: coreHandlers(env.s, marshal),
        marshal,
        closing: () => false,
        onClose: () => {},
        closeTimeoutMs: 50,
      }),
  });
  const session = endpoint.open((name, payload) => {
    pushed.push({ name, payload });
    if (name === "notice") noticed.resolve();
  });
  const ask = () =>
    events.publish({
      type: "AgentEventAppended",
      agent: ag.id,
      event: timelinetest.event({ kind: "permission_request", requestID: "r1", toolName: "Bash" }),
    });
  return { tk, ag, events, session, pushed, ask, noticed: noticed.promise };
}

test("返事待ちの通知と件数を、イベントと一緒に相手へ送る", async () => {
  const { tk, ag, session, pushed, ask, noticed } = open();
  ask();
  await noticed;
  expect(pushed.map((p) => p.name).toSorted()).toEqual(["agentEvent", "badge", "notice"]);
  expect(pushed.find((p) => p.name === "badge")?.payload).toEqual({ count: 1 });
  expect(pushed.find((p) => p.name === "notice")?.payload).toMatchObject({
    taskId: tk.id.toString(),
    agentId: ag.id.toString(),
    requestId: "r1",
  });
  await session.close();
});

test("要求を受け手に渡し、知らない操作は断る", async () => {
  const { ag, session } = open();
  expect(await session.call("setViewing", { agentId: ag.id.toString() })).toEqual({ ok: true, value: undefined });
  for (const method of ["openUrl", "constructor"]) {
    expect(await session.call(method, undefined)).toEqual({
      ok: false,
      error: { code: "conflict", message: "この操作は使えません" },
    });
  }
  await session.close();
});

test("閉じたあとは、要求を断り、イベントも送らない", async () => {
  const { tk, events, session, pushed } = open();
  await session.close();
  expect(await session.call("tree", undefined)).toEqual({
    ok: false,
    error: { code: "conflict", message: "接続が切れています" },
  });
  events.publish({ type: "TaskChanged", task: tk.id });
  expect(pushed).toEqual([]);
});
