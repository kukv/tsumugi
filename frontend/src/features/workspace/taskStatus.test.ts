import { expect, test } from "vitest";
import type { AgentStatus, TaskView } from "../../api/client";
import { sampleTeamTask } from "../../testing/samples";
import { nextDone, taskActivity } from "./taskStatus";

// 先頭がリード、続きがエージェント
const taskWith = (...statuses: AgentStatus[]): TaskView => ({
  ...sampleTeamTask,
  agents: statuses.map((status, i) => ({ ...sampleTeamTask.agents[i], status })),
});

test.each<[string, AgentStatus[], string]>([
  ["対応待ちは作業中より先", ["working", "waiting"], "waiting"],
  ["リードが待っていても、エージェントが動いていれば作業中", ["idle", "working"], "working"],
  ["起動中も作業中", ["starting"], "working"],
  ["待機中と停止中だけなら動きなし", ["idle", "stopped"], "idle"],
  ["メンバーがいない", [], "idle"],
])("タスクの状態: %s", (_, statuses, want) => {
  expect(taskActivity(taskWith(...statuses))).toBe(want);
});

const id = sampleTeamTask.id;

test.each([
  ["作業が終わったら付ける", [], "working", "idle", null, [id]],
  ["異常終了でも付ける", [], "working", "stopped", null, [id]],
  ["対応待ちのまま止まっても付ける", [], "waiting", "stopped", null, [id]],
  ["見ている最中に終わったら付けない", [], "working", "idle", id, []],
  ["もともと動いていなければ付けない", [], "idle", "stopped", null, []],
  ["前の状態を知らなければ付けない", [], undefined, "idle", null, []],
  ["見ていないあいだは残す", [id], "idle", "stopped", null, [id]],
  ["見たら消す", [id], "idle", "idle", id, []],
  ["また動き出したら消す", [id], "idle", "working", null, []],
] as const)("完了: %s", (_, done, before, now, viewing, want) => {
  const known = new Map(before ? [[id, taskActivity(taskWith(before))]] : []);
  expect(nextDone([...done], known, [taskWith(now)], viewing)).toEqual(want);
});

test("完了: 無くなったタスクは忘れる", () => {
  expect(nextDone([id], new Map(), [], null)).toEqual([]);
});
