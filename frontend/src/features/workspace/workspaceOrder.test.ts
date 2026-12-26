import { describe, expect, it } from "vitest";
import type { TaskView } from "../../api/client";
import { sampleOrchestrator, sampleTask, sampleTeamAgent, sampleTeamTask, sampleTree } from "../../testing/samples";
import { waitingCount, waitingMembers, workspaceColors, workspaceWaiting } from "./workspaceOrder";

const idle: TaskView = { ...sampleTask, agents: sampleTask.agents.map((a) => ({ ...a, status: "idle" })) };

describe("workspaceColors", () => {
  it("名前の色を基本にし、重なったら空いている次の色。6 個までは重ならない", () => {
    // どれも文字コードの和を 6 で割った余りが同じ名前
    expect(workspaceColors(["a", "g", "m"])).toEqual([1, 2, 3]);
    expect(new Set(workspaceColors(["a", "g", "m", "s", "y", "ab"])).size).toBe(6);
    // 空いている色が無くなったら、名前の色に戻る
    expect(workspaceColors(["a", "b", "c", "d", "e", "f", "g"])[6]).toBe(1);
  });
});

describe("waitingCount", () => {
  it("オーケストレーターの返事待ちも数える", () => {
    const task: TaskView = {
      ...sampleTeamTask,
      agents: sampleTeamTask.agents.map((a) => (a.role === "orchestrator" ? { ...a, status: "waiting" } : a)),
    };
    expect(waitingCount(task)).toBe(2);
  });

  it("返事待ちがなければ 0", () => {
    expect(waitingCount(idle)).toBe(0);
  });
});

describe("workspaceWaiting", () => {
  it("タスクの返事待ちの和", () => {
    expect(workspaceWaiting(sampleTree[0])).toBe(2);
  });
});

describe("waitingMembers", () => {
  it("全ワークスペースの返事待ちを、オーケストレーターも含めてツリーの順に並べる", () => {
    const orchestrator = { ...sampleOrchestrator, status: "waiting" };
    const team: TaskView = {
      ...sampleTeamTask,
      workspace: "task-mgmt",
      agents: [orchestrator, ...sampleTeamTask.agents.slice(1)],
    };
    const tree = [sampleTree[0], { ...sampleTree[1], tasks: [team] }];
    expect(waitingMembers(tree)).toEqual([
      { task: sampleTask, agent: sampleTask.agents[0] },
      { task: sampleTeamTask, agent: sampleTeamAgent },
      { task: team, agent: orchestrator },
      { task: team, agent: sampleTeamAgent },
    ]);
  });
});
