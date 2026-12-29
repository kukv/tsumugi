import { renderHook } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { AgentStatus, WorkspaceView } from "../../api/client";
import { sampleTask, sampleTree } from "../../testing/samples";
import { useDoneTasks } from "./useDoneTasks";

beforeEach(() => localStorage.clear());

const treeWith = (status: AgentStatus): WorkspaceView[] => [
  { ...sampleTree[0], tasks: [{ ...sampleTask, agents: [{ ...sampleTask.agents[0], status }] }] },
];

function render(tree: WorkspaceView[] | undefined) {
  return renderHook(({ tree, viewing }) => useDoneTasks(tree, viewing), {
    initialProps: { tree, viewing: null as string | null },
  });
}

test("終わったタスクを開き直しても覚えていて、見たら消す", () => {
  const first = render(treeWith("working"));
  expect(first.result.current).toEqual([]);
  first.rerender({ tree: treeWith("idle"), viewing: null });
  expect(first.result.current).toEqual([sampleTask.id]);
  first.unmount();

  // 開き直すと、ツリーはまだ無く、届いたときは停止中
  const second = render(undefined);
  second.rerender({ tree: treeWith("stopped"), viewing: null });
  expect(second.result.current).toEqual([sampleTask.id]);
  second.rerender({ tree: treeWith("stopped"), viewing: sampleTask.id });
  expect(second.result.current).toEqual([]);
  second.unmount();

  expect(render(treeWith("stopped")).result.current).toEqual([]);
});

test.each(["{", '{"a":1}', "[1]"])("壊れた記録(%s)は、何も覚えていないものとして扱う", (raw) => {
  localStorage.setItem("tsumugi.doneTasks", raw);
  expect(render(undefined).result.current).toEqual([]);
});
