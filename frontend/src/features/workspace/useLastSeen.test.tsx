import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { sampleTask, sampleTeamTask } from "../../testing/samples";
import { useLastSeen } from "./useLastSeen";

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

test("見たものをワークスペースごとに覚え、描き直しても残る", () => {
  const { result, unmount } = renderHook(useLastSeen);
  act(() => result.current.seeTask("local", { ...sampleTeamTask, workspace: "blog" }, null));
  act(() => result.current.seeTask("local", sampleTask, sampleTask.agents[0]));
  act(() => result.current.seeWorkspace("local", "blog"));
  unmount();

  expect(renderHook(useLastSeen).result.current.seenOf("local")).toEqual({
    workspace: "blog",
    tasks: {
      blog: { taskId: sampleTeamTask.id, agentId: null },
      "home-lab": { taskId: sampleTask.id, agentId: sampleTask.agents[0].id },
    },
  });
});

test("localStorage を読み書きできなくても、起動しているあいだは覚える", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("読めない");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("書けない");
  });
  const { result } = renderHook(useLastSeen);
  act(() => result.current.seeWorkspace("local", "blog"));
  expect(result.current.seenOf("local").workspace).toBe("blog");
});
