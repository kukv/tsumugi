import { describe, expect, it, vi } from "vitest";
import { connectElectrobunEvents } from "./electrobunEvents";
import { createMessageHub } from "./electrobunMessages";

describe("connectElectrobunEvents", () => {
  it("8 種類のメッセージを AgentEvent に写し、やめたら写さない", () => {
    const hub = createMessageHub();
    const onEvent = vi.fn();
    const disconnect = connectElectrobunEvents(hub.subscribe)(onEvent);

    hub.messages.agentEvent({ agentId: "a1", kind: "message" });
    hub.messages.agentStatus({ agentId: "a1", status: "working" });
    hub.messages.agentActivities({ agentId: "a1" });
    hub.messages.taskChanged({ taskId: "t1" });
    hub.messages.attentionOpen({ taskId: "t1", agentId: "a1", requestId: "r1" });
    hub.messages.remoteChanged({});
    hub.messages.remoteTasksChanged({ peerId: "p1" });
    hub.messages.remoteTimelineChanged({ peerId: "p1", agentId: "a1" });
    expect(onEvent.mock.calls).toEqual([
      [{ type: "event", agentId: "a1", kind: "message" }],
      [{ type: "status", agentId: "a1", status: "working" }],
      [{ type: "activities", agentId: "a1" }],
      [{ type: "task", taskId: "t1" }],
      [{ type: "open", taskId: "t1", agentId: "a1", requestId: "r1" }],
      [{ type: "remote" }],
      [{ type: "remoteTasks", peerId: "p1" }],
      [{ type: "remoteTimeline", peerId: "p1", agentId: "a1" }],
    ]);

    disconnect();
    hub.messages.agentEvent({ agentId: "a1", kind: "message" });
    hub.messages.agentStatus({ agentId: "a1", status: "idle" });
    hub.messages.taskChanged({ taskId: "t1" });
    hub.messages.attentionOpen({ taskId: "t1", agentId: "a1", requestId: "r1" });
    hub.messages.remoteChanged({});
    hub.messages.remoteTasksChanged({ peerId: "p1" });
    hub.messages.remoteTimelineChanged({ peerId: "p1", agentId: "a1" });
    expect(onEvent).toHaveBeenCalledTimes(8);
  });
});
