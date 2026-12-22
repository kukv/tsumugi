import { describe, expect, it } from "vitest";
import type { TaskView, WorkspaceView } from "../../api/client";
import { sampleTask, sampleTeamTask, sampleTree } from "../../testing/samples";
import { orderWorkspaces, visibleWorkspaces, waitingCount, workspaceColor, workspaceWaiting } from "./workspaceOrder";

const idle: TaskView = { ...sampleTask, agents: sampleTask.agents.map((a) => ({ ...a, status: "idle" })) };

function ws(name: string, tasks: TaskView[] = [idle]): WorkspaceView {
  return { name, repos: [], tasks };
}

const waitingTask: TaskView = sampleTask; // メンバーが返事待ち

describe("workspaceColor", () => {
  it("文字コードの和を 6 で割った余りを返す", () => {
    expect(workspaceColor("a")).toBe(97 % 6);
    expect(workspaceColor("ab")).toBe((97 + 98) % 6);
    expect(workspaceColor("")).toBe(0);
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

describe("orderWorkspaces", () => {
  it("recent の順に並べ、残りはツリーの順。知らない名前は無視する", () => {
    const names = orderWorkspaces(sampleTree, ["task-mgmt", "gone"]).map((w) => w.name);
    expect(names).toEqual(["task-mgmt", "home-lab"]);
  });
});

describe("visibleWorkspaces", () => {
  const seven = ["a", "b", "c", "d", "e", "f", "g"].map((n) => ws(n));

  it("返事待ちがなければ最近の 5 個で overflow", () => {
    const r = visibleWorkspaces(seven, ["g", "f", "e", "d", "c", "b", "a"]);
    expect(r.shown.map((w) => w.name)).toEqual(["g", "f", "e", "d", "c"]);
    expect(r.overflow).toBe(true);
  });

  it("最近の順で 7 番目が返事待ちなら入り、5 番目が外れる。並びは ordered の順", () => {
    const list = seven.map((w) => (w.name === "a" ? ws("a", [waitingTask]) : w));
    const r = visibleWorkspaces(list, ["g", "f", "e", "d", "c", "b", "a"]);
    expect(r.shown.map((w) => w.name)).toEqual(["g", "f", "e", "d", "a"]);
    expect(r.overflow).toBe(true);
  });

  it("5 個以下なら全部で overflow なし", () => {
    const r = visibleWorkspaces(seven.slice(0, 4), []);
    expect(r.shown).toHaveLength(4);
    expect(r.overflow).toBe(false);
  });
});
