import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import type { Event } from "../app/events";
import * as agent from "../domain/agent/agent";
import * as task from "../domain/task/task";
import * as timeline from "../domain/timeline/timeline";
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

// Go の TestPublisher のうち、写し方と順番を訳す。送るのは同期で待たないので、Emit が詰まる場合と Close は訳さない
describe("TestPublisher", () => {
  test("Publisher", () => {
    const id = agent.parseID("0193f3a0-0000-7000-8000-000000000002");
    const { p, sent } = connected();
    p.publish({ type: "AgentEventAppended", agent: id, event: new timeline.Event({ kind: timeline.kindToolUse }) });
    p.publish({ type: "AgentStatusChanged", agent: id, status: agent.statusWorking });
    expect(sent).toEqual([
      { name: "agentEvent", payload: { agentId: id.toString(), kind: "tool_use" } },
      { name: "agentStatus", payload: { agentId: id.toString(), status: "working" } },
    ]);
  });
});

describe("TestPublisherTaskChanged", () => {
  test("PublisherTaskChanged", () => {
    const id = task.parseID("0193f3a0-0000-7000-8000-000000000001");
    const { p, sent } = connected();
    p.publish({ type: "TaskChanged", task: id });
    expect(sent).toEqual([{ name: "taskChanged", payload: { taskId: id.toString() } }]);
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
    expect(() => p.publish({ type: "AgentStatusChanged", agent: id, status: agent.statusIdle })).not.toThrow();
    expect(() => p.publish({ type: "AgentStatusChanged", agent: id, status: agent.statusStopped })).not.toThrow();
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
