import { describe, expect, it, test } from "vitest";
import { sampleTask, sampleTeamAgent, sampleTeamTask, sampleTree } from "../../testing/samples";
import { type LastSeen, leadOf, parseLastSeen, resolveSeen } from "./lastSeen";

const [homeLab, taskMgmt] = sampleTree;
const nothing: LastSeen = { workspace: null, tasks: {} };

describe("parseLastSeen", () => {
  it.each([
    ["保存が無い", null],
    ["壊れた JSON", "{"],
    ["null", "null"],
    ["配列", "[]"],
    ["名前が文字列でない", '{"workspace":1}'],
    ["タスクが配列", '{"tasks":["a"]}'],
  ])("%sなら、何も覚えていない", (_, raw) => {
    expect(parseLastSeen(raw)).toEqual(nothing);
  });

  it("形の違うタスクだけを捨て、読めるところは残す", () => {
    const raw = {
      workspace: "home-lab",
      tasks: {
        "home-lab": { taskId: "t1", agentId: "a1" },
        blog: { taskId: "t2", agentId: null },
        a: null,
        b: "t3",
        c: { taskId: 1, agentId: "a1" },
        d: { taskId: "t4" },
        e: { taskId: "t5", agentId: 5 },
      },
    };
    expect(parseLastSeen(JSON.stringify(raw))).toEqual({
      workspace: "home-lab",
      tasks: { "home-lab": { taskId: "t1", agentId: "a1" }, blog: { taskId: "t2", agentId: null } },
    });
  });
});

test("leadOf はリード、いなければ先頭、誰もいなければ null", () => {
  expect(leadOf({ ...sampleTeamTask, agents: [...sampleTeamTask.agents].reverse() })?.role).toBe("lead");
  expect(leadOf(sampleTask)).toBe(sampleTask.agents[0]);
  expect(leadOf({ ...sampleTask, agents: [] })).toBeNull();
});

describe("resolveSeen", () => {
  const seeing = (taskId: string, agentId: string | null): LastSeen => ({
    workspace: "home-lab",
    tasks: { "home-lab": { taskId, agentId } },
  });

  it("覚えたワークスペースとタスクとエージェントを返す", () => {
    expect(resolveSeen(sampleTree, seeing(sampleTeamTask.id, sampleTeamAgent.id))).toEqual({
      workspace: homeLab,
      task: sampleTeamTask,
      agent: sampleTeamAgent,
    });
  });

  it("初めてか、消えたワークスペースなら、先頭のワークスペースの先頭のタスク", () => {
    const first = { workspace: homeLab, task: sampleTask, agent: sampleTask.agents[0] };
    expect(resolveSeen(sampleTree, nothing)).toEqual(first);
    expect(resolveSeen(sampleTree, { workspace: "gone", tasks: {} })).toEqual(first);
  });

  it("消えたタスクなら、そのワークスペースの先頭のタスク", () => {
    const seen = { workspace: "task-mgmt", tasks: { "task-mgmt": { taskId: "gone", agentId: sampleTeamAgent.id } } };
    const [task] = taskMgmt.tasks;
    expect(resolveSeen(sampleTree, seen)).toEqual({ workspace: taskMgmt, task, agent: task.agents[0] });
  });

  it.each([["gone"], [null]])("エージェントが %s なら、リード", (agentId) => {
    const { task, agent } = resolveSeen(sampleTree, seeing(sampleTeamTask.id, agentId));
    expect(task).toBe(sampleTeamTask);
    expect(agent?.role).toBe("lead");
  });

  it("タスクかワークスペースが無ければ null", () => {
    const empty = {
      name: "empty",
      title: "empty",
      dir: "/Users/me/dev/workspaces/empty",
      repos: [],
      specReview: true,
      sandbox: true,
      groups: [],
      tasks: [],
      archivedTasks: [],
    };
    expect(resolveSeen([empty], nothing)).toEqual({ workspace: empty, task: null, agent: null });
    expect(resolveSeen([], nothing)).toEqual({ workspace: null, task: null, agent: null });
  });
});
