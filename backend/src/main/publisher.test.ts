import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import type { Event } from "../app/events";
import * as agent from "../domain/agent/agent";
import * as remote from "../domain/remote/remote";
import * as task from "../domain/task/task";
import * as timelinetest from "../timelinetest/timelinetest";
import { type Messages, Publisher } from "./publisher";

type Sent = { name: keyof Messages; payload: unknown };

// connected は送ったものを記録する送り先を結んだ Publisher。
function connected(): { p: Publisher; sent: Sent[] } {
  const sent: Sent[] = [];
  const p = new Publisher();
  p.connect((name, payload) => {
    sent.push({ name, payload });
  });
  return { p, sent };
}

// 写し方と順番を確かめる。送るのは同期で待たないので、送りが詰まる場合と閉じる場合は無い
describe("TestPublisher", () => {
  test("Publisher", () => {
    const id = agent.parseID("0193f3a0-0000-7000-8000-000000000002");
    const { p, sent } = connected();
    p.publish({ type: "AgentEventAppended", agent: id, event: timelinetest.event({ kind: "tool_use" }) });
    p.publish({ type: "AgentStatusChanged", agent: id, status: "working" });
    p.publish({ type: "AgentActivitiesChanged", agent: id });
    p.publish({ type: "RemoteChanged" });
    // 手元の画面は自分で取り直すので、流さない
    p.publish({ type: "TaskListChanged" });
    const peer = remote.newFingerprint("1".repeat(64));
    p.publish({ type: "RemoteTasksChanged", peer });
    p.publish({ type: "RemoteTimelineChanged", peer, agent: "agent" });
    expect(sent).toEqual([
      { name: "agentEvent", payload: { agentId: id.toString(), kind: "tool_use" } },
      { name: "agentStatus", payload: { agentId: id.toString(), status: "working" } },
      { name: "agentActivities", payload: { agentId: id.toString() } },
      { name: "remoteChanged", payload: {} },
      { name: "remoteTasksChanged", payload: { peerId: peer } },
      { name: "remoteTimelineChanged", payload: { peerId: peer, agentId: "agent" } },
    ]);
  });
});

describe("Publisher", () => {
  let warned: Mock<typeof console.warn>;
  let logged: Mock<typeof console.error>;
  beforeEach(() => {
    warned = spyOn(console, "warn").mockImplementation(() => {});
    logged = spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    warned.mockRestore();
    logged.mockRestore();
  });

  test("送り先を結ぶ前のイベントは捨ててログに残し、結んだあとのものから送る", () => {
    const id = task.parseID("0193f3a0-0000-7000-8000-000000000001");
    const p = new Publisher();
    expect(() => p.publish({ type: "TaskChanged", task: id })).not.toThrow();
    expect(warned).toHaveBeenCalledWith("画面がまだ無いのでイベントを捨てます", { name: "taskChanged" });

    const sent: Sent[] = [];
    p.connect((name, payload) => {
      sent.push({ name, payload });
    });
    p.publish({ type: "TaskChanged", task: id });
    // 結ぶ前の 1 件は溜めずに捨てている
    expect(sent).toEqual([{ name: "taskChanged", payload: { taskId: id.toString() } }]);
  });

  test("送り先が投げても publish は投げず、ログに残して次も送る", () => {
    const id = agent.parseID("0193f3a0-0000-7000-8000-000000000002");
    const p = new Publisher();
    let calls = 0;
    p.connect(() => {
      calls++;
      throw new Error("webview がありません");
    });
    expect(() => p.publish({ type: "AgentStatusChanged", agent: id, status: "idle" })).not.toThrow();
    expect(() => p.publish({ type: "AgentStatusChanged", agent: id, status: "stopped" })).not.toThrow();
    expect(calls).toBe(2);
    expect(logged).toHaveBeenCalledWith("画面へイベントを送れません", {
      name: "agentStatus",
      err: "webview がありません",
    });
  });

  test("送り先が Error でない値を投げても publish は投げない", () => {
    const id = task.parseID("0193f3a0-0000-7000-8000-000000000001");
    const p = new Publisher();
    p.connect(() => {
      throw "壊れた";
    });
    expect(() => p.publish({ type: "TaskChanged", task: id })).not.toThrow();
    expect(logged).toHaveBeenCalledWith("画面へイベントを送れません", { name: "taskChanged", err: "壊れた" });
  });

  test("知らない種類のイベントはログに残して捨て、投げない", () => {
    const { p, sent } = connected();
    const unknown = { type: "Unknown" } as unknown as Event;
    expect(() => p.publish(unknown)).not.toThrow();
    expect(sent).toEqual([]);
    expect(logged).toHaveBeenCalledWith("知らない種類のイベントです", { event: unknown });
  });

  test("disconnect のあとのイベントは捨ててログに残し、送り先を呼ばない", () => {
    const id = task.parseID("0193f3a0-0000-7000-8000-000000000001");
    const { p, sent } = connected();
    p.disconnect();
    expect(() => p.publish({ type: "TaskChanged", task: id })).not.toThrow();
    expect(sent).toEqual([]);
    expect(warned).toHaveBeenCalledWith("画面がまだ無いのでイベントを捨てます", { name: "taskChanged" });
  });
});
