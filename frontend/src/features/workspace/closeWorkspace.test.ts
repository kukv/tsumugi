import { expect, test } from "vitest";
import type { TaskView } from "../../api/client";
import { sampleTask } from "../../testing/samples";
import { closeRows } from "./closeWorkspace";

const renovate: TaskView = {
  id: "task-renovate",
  name: "add-renovate",
  title: "add-renovate",
  workspace: "home-lab",
  solo: true,
  agents: [{ ...sampleTask.agents[0], id: "agent-br", name: "br-cluster", status: "working" }],
};

test("未コミットと未 push を理由に並べ、閉じられないとする", () => {
  const rows = closeRows([renovate], {
    [renovate.id]: [{ agent: "br-cluster", worktree: "/w", uncommitted: ["a", "b", "c"], unpushed: 2 }],
  });

  expect(rows).toEqual([
    {
      task: renovate,
      reasons: ["br-cluster: 未コミットの変更 3 ファイル", "br-cluster: 未 push のコミット 2"],
      closable: false,
    },
  ]);
});

test("ターミナルで操作中のメンバーがいれば、妨げが無くても閉じられない", () => {
  const terminal: TaskView = { ...sampleTask, agents: [{ ...sampleTask.agents[0], status: "terminal" }] };

  expect(closeRows([terminal], { [terminal.id]: [] })[0]).toEqual({
    task: terminal,
    reasons: ["zitadel-tf がターミナルで操作中"],
    closable: false,
  });
});

test("妨げが無ければ閉じられる", () => {
  expect(closeRows([sampleTask], { [sampleTask.id]: [] })[0]).toEqual({ task: sampleTask, reasons: [], closable: true });
});

test("まだ調べ終えていないタスクは閉じられない", () => {
  expect(closeRows([sampleTask], {})[0]).toEqual({ task: sampleTask, reasons: ["調べています…"], closable: false });
});
