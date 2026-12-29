import { expect, test } from "bun:test";
import { captureLogs } from "../../app/remote/helpers.test";
import { routePush } from "./pushes";

const logs = captureLogs();
const from = { id: "m1", name: "win" };
const taskId = "0193f3a0-0000-7000-8000-000000000001";
const agentId = "0193f3a0-0000-7000-8000-000000000002";

function route(name: string, payload: unknown): unknown[] {
  const got: unknown[] = [];
  routePush(
    {
      send: (n, p) => got.push([n, p]),
      notify: (m, n) => got.push(["notify", m.id, n.request.requestID, n.title, n.body]),
      count: (machine, count) => got.push(["count", machine, count]),
    },
    from,
    name,
    payload,
  );
  return got;
}

test("決めた項目だけを組み直して画面へ送る", () => {
  expect(route("agentEvent", { agentId, kind: "text", extra: "x" })).toEqual([
    ["remoteEvent", { machine: "m1", name: "agentEvent", payload: { agentId, kind: "text" } }],
  ]);
  expect(route("agentStatus", { agentId, status: "idle" })).toEqual([
    ["remoteEvent", { machine: "m1", name: "agentStatus", payload: { agentId, status: "idle" } }],
  ]);
  expect(route("taskChanged", { taskId })).toEqual([
    ["remoteEvent", { machine: "m1", name: "taskChanged", payload: { taskId } }],
  ]);
});

test("通知の長い文は切り詰め、件数はそのまま渡す", () => {
  const notice = { taskId, agentId, requestId: "r1", title: "題", body: "あ".repeat(5000) };
  expect(route("notice", notice)).toEqual([["notify", "m1", "r1", "題", `${"あ".repeat(1000)}…`]]);
  expect(route("badge", { count: 3 })).toEqual([["count", "m1", 3]]);
  expect(route("withdraw", { taskId, agentId, requestId: "r1" })).toEqual([]);
  expect(logs()).toBe("");
});

test.each([
  ["agentEvent", undefined],
  ["agentEvent", { agentId: "x", kind: "text" }],
  ["agentStatus", { agentId, status: 1 }],
  ["taskChanged", { taskId: "../x" }],
  ["notice", { taskId, agentId, requestId: "", title: "t", body: "b" }],
  ["notice", { taskId, agentId, requestId: "r".repeat(500), title: "t", body: "b" }],
  ["notice", { taskId, agentId, requestId: "r", title: 1, body: "b" }],
  ["badge", { count: -1 }],
  ["badge", { count: 1.5 }],
  ["badge", { count: "3" }],
  ["windowFrame", { fullscreen: true }],
  ["attentionOpen", { taskId, agentId, requestId: "r" }],
])("形が違うか、受けない名前なら捨てる: %s %p", (name, payload) => {
  expect(route(name, payload)).toEqual([]);
  expect(logs()).toContain("捨てます");
});
