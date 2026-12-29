import { expect, test } from "vitest";
import type { RemoteMessages } from "../../../backend/src/rpc/remote";
import { connectRemoteEvents, type RemoteEvent, type SubscribeRemoteMessages } from "./remoteEvents";

function setup() {
  const listeners = new Map<string, (payload: never) => void>();
  const subscribe: SubscribeRemoteMessages = (name, listener) => {
    listeners.set(name, listener as (payload: never) => void);
    return () => listeners.delete(name);
  };
  const got: RemoteEvent[] = [];
  const off = connectRemoteEvents(subscribe)((e) => got.push(e));
  const emit = <K extends keyof RemoteMessages>(name: K, payload: RemoteMessages[K]) =>
    listeners.get(name)?.(payload as never);
  return { got, emit, off, listeners };
}

const remote = (name: string, payload: unknown) => ({ machine: "m-win", name, payload });

test("相手のメッセージを、PC の ID を付けて写す", () => {
  const { got, emit, off, listeners } = setup();
  emit("machineChanged", { id: "m-win" });
  emit("remoteEvent", remote("agentEvent", { agentId: "a1", kind: "message" }));
  emit("remoteEvent", remote("agentStatus", { agentId: "a1", status: "idle" }));
  emit("remoteEvent", remote("taskChanged", { taskId: "t1" }));
  emit("remoteAttentionOpen", { machine: "m-win", taskId: "t1", agentId: "a1", requestId: "r1" });
  expect(got).toEqual([
    { type: "changed", machine: "m-win" },
    { type: "event", machine: "m-win", event: { type: "event", agentId: "a1", kind: "message" } },
    { type: "event", machine: "m-win", event: { type: "status", agentId: "a1", status: "idle" } },
    { type: "event", machine: "m-win", event: { type: "task", taskId: "t1" } },
    { type: "open", machine: "m-win", target: { taskId: "t1", agentId: "a1", requestId: "r1" } },
  ]);
  off();
  expect(listeners.size).toBe(0);
});

test.each([
  ["attentionOpen", { taskId: "t1", agentId: "a1", requestId: "r1" }],
  ["windowFrame", { fullscreen: true }],
  ["unknown", {}],
  ["agentEvent", null],
  ["agentEvent", { agentId: 1, kind: "message" }],
  ["agentStatus", { agentId: "a1", status: "toString" }],
  ["taskChanged", {}],
])("相手の窓の話(attentionOpen など)と、形の合わないものは捨てる: %s %o", (name, payload) => {
  const { got, emit } = setup();
  emit("remoteEvent", remote(name, payload));
  expect(got).toEqual([]);
});
