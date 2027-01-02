import { useQuery } from "@tanstack/react-query";
import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ChangesView, ItemView, PullRequestView } from "../api/client";
import { advance } from "../testing/advance";
import { fakeApi } from "../testing/fakeApi";
import { renderWithApi } from "../testing/render";
import { sampleChanges, samplePullRequest, sampleTimeline, sampleTree } from "../testing/samples";
import type { AgentEvent, ConnectAgentEvents } from "./agentEvents";
import { useApp } from "./AppProviders";
import { queryKeys } from "./queryKeys";
import { useAgentEvents } from "./useAgentEvents";

afterEach(() => vi.useRealTimers());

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

type OnOpen = Parameters<typeof useAgentEvents>[0];

// 2 体の時系列と成果、ツリーを見ている画面
function Probe({ onOpen }: { onOpen: OnOpen }) {
  const { api } = useApp();
  // Shell と同じく、描き直すたびに新しい関数を渡す
  useAgentEvents((target) => onOpen(target));
  useQuery({ queryKey: ["timeline", "a1"], queryFn: () => api.timeline("a1") });
  useQuery({ queryKey: ["timeline", "a2"], queryFn: () => api.timeline("a2") });
  useQuery({ queryKey: ["changes", "a1", "w"], queryFn: () => api.changes("a1", "w") });
  useQuery({ queryKey: ["changes", "a2", "w"], queryFn: () => api.changes("a2", "w") });
  useQuery({ queryKey: ["pull-request", "a1", "w"], queryFn: () => api.pullRequest("a1", "w") });
  useQuery({ queryKey: ["pull-request", "a2", "w"], queryFn: () => api.pullRequest("a2", "w") });
  useQuery({ queryKey: ["tree"], queryFn: () => api.tree() });
  useQuery({ queryKey: queryKeys.currentWorks, queryFn: () => api.currentWorks() });
  useQuery({ queryKey: ["plan-usage"], queryFn: () => api.planUsage() });
  useQuery({
    queryKey: ["applied-model", "a1", "", ""],
    queryFn: () => api.appliedModel("a1", { ai: "claude", model: "", effort: "" }),
  });
  useQuery({ queryKey: ["context-usage", "a1"], queryFn: () => api.contextUsage("a1") });
  useQuery({ queryKey: ["context-usage", "a2"], queryFn: () => api.contextUsage("a2") });
  useQuery({ queryKey: ["activities", "a1"], queryFn: () => api.activities("a1") });
  useQuery({ queryKey: ["remote"], queryFn: () => api.remoteStatus() });
  return null;
}

function setup() {
  const timeline = vi.fn<(agentId: string) => Promise<ItemView[]>>(async () => sampleTimeline);
  const tree = vi.fn(async () => sampleTree);
  const changes = vi.fn<(agentId: string) => Promise<ChangesView>>(async () => sampleChanges);
  const pullRequest = vi.fn<(agentId: string) => Promise<PullRequestView>>(async () => samplePullRequest);
  const planUsage = vi.fn(fakeApi().planUsage);
  const contextUsage = vi.fn(fakeApi().contextUsage);
  const activities = vi.fn(fakeApi().activities);
  const currentWorks = vi.fn(async () => []);
  const appliedModel = vi.fn(fakeApi().appliedModel);
  const remoteStatus = vi.fn(fakeApi().remoteStatus);
  const { events, emit } = fakeEvents();
  const subscribe = vi.fn(events);
  const onOpen = vi.fn<OnOpen>();
  renderWithApi(<Probe onOpen={onOpen} />, {
    api: fakeApi({
      timeline,
      tree,
      changes,
      pullRequest,
      planUsage,
      contextUsage,
      activities,
      currentWorks,
      appliedModel,
      remoteStatus,
    }),
    events: subscribe,
  });
  const calls = (agentId: string) => timeline.mock.calls.filter(([id]) => id === agentId).length;
  const contextCalls = (agentId: string) => contextUsage.mock.calls.filter(([id]) => id === agentId).length;
  return {
    tree,
    emit,
    calls,
    changes,
    pullRequest,
    planUsage,
    contextCalls,
    activities,
    currentWorks,
    appliedModel,
    remoteStatus,
    subscribe,
    onOpen,
  };
}

test("agent:event で timeline を取り直す", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { tree, emit, calls } = setup();
  await waitFor(() => expect(calls("a1")).toBe(1));
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));

  // 作業中は行ごとに来る。続けて来ても 1 回にまとめて取り直す
  emit({ type: "event", agentId: "a1", kind: "tool_use" });
  emit({ type: "event", agentId: "a1", kind: "tool_result" });
  emit({ type: "event", agentId: "a1", kind: "message" });

  await waitFor(() => expect(calls("a1")).toBe(2));
  await advance(300);
  expect(calls("a1")).toBe(2);
  // ほかのエージェントの時系列とツリーは取り直さない
  expect(calls("a2")).toBe(1);
  expect(tree).toHaveBeenCalledTimes(1);
});

test("activities と、止まったときに、動かしているものを取り直す", async () => {
  const { tree, emit, activities } = setup();
  await waitFor(() => expect(activities).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));

  emit({ type: "activities", agentId: "a1" });
  await waitFor(() => expect(activities).toHaveBeenCalledTimes(2));
  expect(tree).toHaveBeenCalledTimes(1);

  emit({ type: "status", agentId: "a1", status: "stopped" });
  await waitFor(() => expect(activities).toHaveBeenCalledTimes(3));
});

test("event が 3 つ続いても作業の要約は 1 回だけ取り直す", async () => {
  const { emit, currentWorks } = setup();
  await waitFor(() => expect(currentWorks).toHaveBeenCalledTimes(1));
  vi.useFakeTimers();
  try {
    emit({ type: "event", agentId: "a1", kind: "tool_use" });
    emit({ type: "event", agentId: "a2", kind: "tool_result" });
    emit({ type: "event", agentId: "a1", kind: "message" });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(currentWorks).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("状態と activities が変わるたびに作業の要約を取り直す", async () => {
  const { emit, currentWorks } = setup();
  await waitFor(() => expect(currentWorks).toHaveBeenCalledTimes(1));
  emit({ type: "status", agentId: "a1", status: "stopped" });
  await waitFor(() => expect(currentWorks).toHaveBeenCalledTimes(2));
  emit({ type: "activities", agentId: "a2" });
  await waitFor(() => expect(currentWorks).toHaveBeenCalledTimes(3));
});

test("remote でリモート接続の状態を取り直し、ほかは取り直さない", async () => {
  const { tree, emit, remoteStatus } = setup();
  await waitFor(() => expect(remoteStatus).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));

  emit({ type: "remote" });

  await waitFor(() => expect(remoteStatus).toHaveBeenCalledTimes(2));
  expect(tree).toHaveBeenCalledTimes(1);
});

test("turn_end で差分と PR も取り直し、ほかの種類では取り直さない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { emit, calls, changes, pullRequest } = setup();
  await waitFor(() => expect(calls("a1")).toBe(1));
  await waitFor(() => expect(pullRequest).toHaveBeenCalledTimes(2));
  expect(changes).toHaveBeenCalledTimes(2);

  emit({ type: "event", agentId: "a1", kind: "tool_result" });
  await waitFor(() => expect(calls("a1")).toBe(2));
  await advance(300);
  expect(changes).toHaveBeenCalledTimes(2);
  expect(pullRequest).toHaveBeenCalledTimes(2);

  // 直前の message で時系列の取り直しが待っていても、差分と PR は落とさない。続けて来ても 1 回にまとめる
  emit({ type: "event", agentId: "a1", kind: "message" });
  emit({ type: "event", agentId: "a1", kind: "turn_end" });
  emit({ type: "event", agentId: "a1", kind: "turn_end" });
  await waitFor(() => expect(pullRequest).toHaveBeenCalledTimes(3));
  await advance(300);
  expect(calls("a1")).toBe(3);
  // 取り直すのは、ターンが終わったエージェントの分だけ
  expect(changes.mock.calls.slice(2)).toEqual([["a1", "w"]]);
  expect(pullRequest.mock.calls.slice(2)).toEqual([["a1", "w"]]);
});

test("agent:status で tree を取り直す", async () => {
  const { tree, emit, calls } = setup();
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(calls("a1")).toBe(1));

  emit({ type: "status", agentId: "a1", status: "working" });

  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(calls("a1")).toBe(1);
});

test("agent:status で、そのエージェントの実際のモデルを取り直す", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { emit, appliedModel } = setup();
  await waitFor(() => expect(appliedModel).toHaveBeenCalledTimes(1));
  emit({ type: "status", agentId: "a2", status: "working" });
  await advance(300);
  expect(appliedModel).toHaveBeenCalledTimes(1);
  emit({ type: "status", agentId: "a1", status: "working" });
  await waitFor(() => expect(appliedModel).toHaveBeenCalledTimes(2));
  await advance(300);
  expect(appliedModel).toHaveBeenCalledTimes(2);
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

test("open ではクエリを取り直さず、onOpen を呼ぶ", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { tree, emit, calls, onOpen } = setup();
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(calls("a1")).toBe(1));

  emit({ type: "open", taskId: "t1", agentId: "a1", requestId: "r1" });

  expect(onOpen).toHaveBeenCalledWith({ taskId: "t1", agentId: "a1", requestId: "r1" });
  await advance(300);
  expect(tree).toHaveBeenCalledTimes(1);
  expect(calls("a1")).toBe(1);
});

test("描き直しで onOpen が新しくなっても、購読し直さない", async () => {
  const { tree, emit, subscribe, onOpen } = setup();
  // 読み込みが終わると Probe が描き直される
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));
  emit({ type: "status", agentId: "a1", status: "working" });
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));

  emit({ type: "open", taskId: "t1", agentId: "a1", requestId: "r1" });

  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(subscribe).toHaveBeenCalledTimes(1);
});

test("agent:status の idle でだけ、プランの使用率を取り直す", async () => {
  const { tree, emit, planUsage } = setup();
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(planUsage).toHaveBeenCalledTimes(1));

  emit({ type: "status", agentId: "a1", status: "working" });
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(planUsage).toHaveBeenCalledTimes(1);

  emit({ type: "status", agentId: "a1", status: "idle" });
  await waitFor(() => expect(planUsage).toHaveBeenCalledTimes(2));
});

test("agent:status の idle で、そのエージェントのコンテキストの使用率だけを取り直す", async () => {
  const { tree, emit, contextCalls } = setup();
  await waitFor(() => expect(contextCalls("a1")).toBe(1));
  expect(contextCalls("a2")).toBe(1);

  emit({ type: "status", agentId: "a1", status: "working" });
  await waitFor(() => expect(tree).toHaveBeenCalledTimes(2));
  expect(contextCalls("a1")).toBe(1);

  emit({ type: "status", agentId: "a1", status: "idle" });
  await waitFor(() => expect(contextCalls("a1")).toBe(2));
  expect(contextCalls("a2")).toBe(1);
});
