import { expect, test } from "vitest";
import type { TaskView } from "../../api/client";
import { defaultChoice, sampleTask } from "../../testing/samples";
import { closeRows } from "./closeWorkspace";

const renovate: TaskView = {
  id: "task-renovate",
  name: "add-renovate",
  title: "add-renovate",
  workspace: "home-lab",
  groupId: "",
  spawnChoice: defaultChoice,
  agents: [{ ...sampleTask.agents[0], id: "agent-br", name: "aurora", status: "working" }],
  outcomes: [],
};

test("未コミットと未 push を理由に並べ、閉じられないとする", () => {
  const rows = closeRows([renovate], {
    [renovate.id]: [{ agent: "aurora", worktree: "/w", uncommitted: ["a", "b", "c"], unpushed: 2, submodules: false }],
  });

  expect(rows).toEqual([
    {
      task: renovate,
      reasons: ["aurora: 未コミットの変更 3 ファイル", "aurora: 未 push のコミット 2"],
      notes: [],
      closable: false,
    },
  ]);
});

test("妨げが無ければ閉じられる", () => {
  expect(closeRows([sampleTask], { [sampleTask.id]: [] })[0]).toEqual({
    task: sampleTask,
    reasons: [],
    notes: [],
    closable: true,
  });
});

test("まだ調べ終えていないタスクは閉じられない", () => {
  expect(closeRows([sampleTask], {})[0]).toEqual({ task: sampleTask, reasons: ["確認中"], notes: [], closable: false });
});
