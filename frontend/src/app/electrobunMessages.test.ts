import { describe, expect, it, vi } from "vitest";
import { createMessageHub } from "./electrobunMessages";

describe("createMessageHub", () => {
  it("bun からのメッセージの全部の種類を、それぞれの購読者に配り、やめたら配らない", () => {
    const hub = createMessageHub();
    const payloads = {
      agentEvent: { agentId: "a1", kind: "message" },
      agentStatus: { agentId: "a1", status: "working" },
      taskChanged: { taskId: "t1" },
      attentionOpen: { taskId: "t1", agentId: "a1", requestId: "r1" },
      windowFrame: { fullscreen: true },
      machineChanged: { id: "m-win" },
      remoteEvent: { machine: "m-win", name: "taskChanged", payload: { taskId: "t1" } },
      remoteAttentionOpen: { machine: "m-win", taskId: "t1", agentId: "a1", requestId: "r1" },
    } as const;
    const names = Object.keys(payloads) as (keyof typeof payloads)[];
    expect(Object.keys(hub.messages).sort()).toEqual([...names].sort());

    for (const name of names) {
      const listener = vi.fn();
      const off = hub.subscribe(name, listener);
      hub.messages[name](payloads[name] as never);
      expect(listener).toHaveBeenCalledExactlyOnceWith(payloads[name]);

      off();
      hub.messages[name](payloads[name] as never);
      expect(listener).toHaveBeenCalledOnce();
    }
  });

  it("同じ名前の購読者が複数いれば、全員に配る", () => {
    const hub = createMessageHub();
    const first = vi.fn();
    const second = vi.fn();
    hub.subscribe("taskChanged", first);
    hub.subscribe("taskChanged", second);
    hub.subscribe("agentStatus", vi.fn());

    hub.messages.taskChanged({ taskId: "t1" });
    expect(first).toHaveBeenCalledWith({ taskId: "t1" });
    expect(second).toHaveBeenCalledWith({ taskId: "t1" });
  });

  it("購読者の 1 つが投げても、残りの購読者に配り、投げたものをログに残す", () => {
    const hub = createMessageHub();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = new Error("壊れた");
    try {
      hub.subscribe("taskChanged", () => {
        throw broken;
      });
      const second = vi.fn();
      hub.subscribe("taskChanged", second);

      expect(() => hub.messages.taskChanged({ taskId: "t1" })).not.toThrow();
      expect(second).toHaveBeenCalledWith({ taskId: "t1" });
      expect(logged).toHaveBeenCalledWith("メッセージの購読者が投げました", { name: "taskChanged", err: broken });
    } finally {
      logged.mockRestore();
    }
  });
});
