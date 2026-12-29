import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import type { Request } from "./api/electrobun";
import type { RemoteRequest } from "./api/remote";
import { createMessageHub } from "./app/electrobunMessages";
import { mount } from "./mount";
import { fakeApi } from "./testing/fakeApi";
import { sampleLocal, sampleWindows } from "./testing/fakeRemote";
import { sampleAgent, sampleTask, sampleTree } from "./testing/samples";
import { stubScroll } from "./testing/stubScroll";

beforeEach(() => localStorage.clear());

test("ほかの PC の一覧と要求と通知を、bun との 1 本のつなぎに流す", async () => {
  stubScroll();
  const hub = createMessageHub();
  const local = fakeApi() as unknown as Record<string, () => Promise<unknown>>;
  const windowsTree = [{ ...sampleTree[0], tasks: [{ ...sampleTask, title: "Windows のタスク" }] }];
  let machines = [sampleLocal];
  const answer = async (method: string, params: unknown): Promise<unknown> => {
    if (method === "machines") return machines;
    if (method !== "remoteCall") return local[method]();
    const call = params as { machine: string; method: string };
    expect(call.machine).toBe(sampleWindows.id);
    return call.method === "tree" ? windowsTree : local[call.method]();
  };
  const request = async (method: string, params: unknown) => ({ ok: true, value: await answer(method, params) });

  const root = document.body.appendChild(document.createElement("div"));
  let unmount = () => {};
  act(() => {
    unmount = mount(root, {
      request: request as unknown as Request,
      subscribe: hub.subscribe,
      remote: { request: request as unknown as RemoteRequest, subscribe: hub.subscribe },
    });
  });
  // 外さないと、画面のタイマーが、テストの環境が片づいたあとに動いて落ちる
  onTestFinished(() => act(() => unmount()));
  await screen.findByRole("heading", { level: 1, name: "fix-warden-login" });

  machines = [sampleLocal, sampleWindows];
  act(() => hub.messages.machineChanged({ id: sampleWindows.id }));
  await waitFor(() => expect(screen.getByRole("button", { name: "対応待ち 3 件" })).toBeTruthy());

  act(() =>
    hub.messages.remoteAttentionOpen({
      machine: sampleWindows.id,
      taskId: sampleTask.id,
      agentId: sampleAgent.id,
      requestId: "req_01",
    }),
  );
  await screen.findByRole("heading", { level: 1, name: "Windows のタスク" });

  windowsTree[0].tasks[0].title = "変わった名前";
  act(() =>
    hub.messages.remoteEvent({ machine: sampleWindows.id, name: "taskChanged", payload: { taskId: sampleTask.id } }),
  );
  await screen.findByRole("heading", { level: 1, name: "変わった名前" });
});
