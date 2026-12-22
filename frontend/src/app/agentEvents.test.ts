import { Events } from "@wailsio/runtime";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentEvent, connectWailsEvents } from "./agentEvents";

vi.mock("@wailsio/runtime", () => ({ Events: { On: vi.fn() } }));

type Handler = (e: { data: unknown }) => void;

// 購読された名前ごとの受け手を返す
function subscribe(onEvent: (e: AgentEvent) => void): Record<string, Handler> {
  const handlers: Record<string, Handler> = {};
  vi.mocked(Events.On).mockImplementation(((name: string, h: Handler) => {
    handlers[name] = h;
    return () => {};
  }) as unknown as typeof Events.On);
  connectWailsEvents(onEvent);
  return handlers;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("connectWailsEvents", () => {
  it("中身が null のイベントは無視し、中身があれば渡す", () => {
    const onEvent = vi.fn();
    const handlers = subscribe(onEvent);

    handlers["agent:event"]({ data: null });
    handlers["agent:status"]({ data: null });
    handlers["task:changed"]({ data: null });
    expect(onEvent).not.toHaveBeenCalled();

    handlers["agent:event"]({ data: { agentId: "a1", kind: "message" } });
    handlers["agent:status"]({ data: { agentId: "a1", status: "working" } });
    expect(onEvent).toHaveBeenCalledWith({ type: "event", agentId: "a1", kind: "message" });
    expect(onEvent).toHaveBeenCalledWith({ type: "status", agentId: "a1", status: "working" });

    handlers["task:changed"]({ data: { taskId: "t1" } });
    expect(onEvent).toHaveBeenCalledWith({ type: "task", taskId: "t1" });
  });

  it("attention:open を open のイベントにする", () => {
    const onEvent = vi.fn();
    const handlers = subscribe(onEvent);

    handlers["attention:open"]({ data: null });
    expect(onEvent).not.toHaveBeenCalled();

    handlers["attention:open"]({ data: { taskId: "t1", agentId: "a1", requestId: "r1" } });
    expect(onEvent).toHaveBeenCalledWith({ type: "open", taskId: "t1", agentId: "a1", requestId: "r1" });
  });
});
