import { useQuery } from "@tanstack/react-query";
import { act, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { ItemView } from "../api/client";
import { fakeApi } from "../testing/fakeApi";
import { renderWithApi } from "../testing/render";
import { sampleTimeline, sampleTree } from "../testing/samples";
import type { AgentEvent, ConnectAgentEvents } from "./agentEvents";
import { useApp } from "./AppProviders";
import { useAgentEvents } from "./useAgentEvents";

// 偽の ConnectAgentEvents。emit で購読者にイベントを流す
function fakeEvents() {
  const listeners = new Set<(e: AgentEvent) => void>();
  const events: ConnectAgentEvents = (onEvent) => {
    listeners.add(onEvent);
    return () => listeners.delete(onEvent);
  };
  const emit = (e: AgentEvent) => act(() => listeners.forEach((l) => l(e)));
  return { events, emit };
}

// 2 体の時系列とツリーを見ている画面
function Probe() {
  const { api } = useApp();
  useAgentEvents();
  useQuery({ queryKey: ["timeline", "a1"], queryFn: () => api.timeline("a1") });
  useQuery({ queryKey: ["timeline", "a2"], queryFn: () => api.timeline("a2") });
  useQuery({ queryKey: ["tree"], queryFn: () => api.tree() });
  return null;
}

function setup() {
  const timeline = vi.fn<(agentId: string) => Promise<ItemView[]>>(async () => sampleTimeline);
  const tree = vi.fn(async () => sampleTree);
  const { events, emit } = fakeEvents();
  renderWithApi(<Probe />, { api: fakeApi({ timeline, tree }), events });
  const calls = (agentId: string) => timeline.mock.calls.filter(([id]) => id === agentId).length;
  return { tree, emit, calls };
}

test("agent:event で timeline を取り直す", async () => {
  const { tree, emit, calls } = setup();
  await waitFor(() => expect(calls("a1")).toBe(1));
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));

  // 作業中は行ごとに来る。続けて来ても 1 回にまとめて取り直す
  emit({ type: "event", agentId: "a1", kind: "tool_use" });
  emit({ type: "event", agentId: "a1", kind: "tool_result" });
  emit({ type: "event", agentId: "a1", kind: "message" });

  await waitFor(() => expect(calls("a1")).toBe(2));
  await act(() => new Promise((r) => setTimeout(r, 300)));
  expect(calls("a1")).toBe(2);
  // ほかのエージェントの時系列とツリーは取り直さない
  expect(calls("a2")).toBe(1);
  expect(tree).toHaveBeenCalledTimes(1);
});

test("agent:status で tree を取り直す", async () => {
  const { tree, emit, calls } = setup();
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(calls("a1")).toBe(1));

  emit({ type: "status", agentId: "a1", status: "working" });

  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(calls("a1")).toBe(1);
});

test("task:changed で tree を取り直す", async () => {
  const { tree, emit, calls } = setup();
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(calls("a1")).toBe(1));

  // ws_spawn でエージェントが増えた
  emit({ type: "task", taskId: "t1" });

  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(calls("a1")).toBe(1);
});
