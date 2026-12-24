import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as agent from "../agent/agent";
import { ConflictError } from "../errors";
import {
  addPlanned,
  mustBranch,
  mustCheckout,
  mustTaskName,
  newAgent,
  newWorkspace,
  orchestratedTask,
} from "./helpers.test";
import * as task from "./task";

describe("TestPlanSpawn", () => {
  test("PlanSpawn", () => {
    let tk = orchestratedTask("github.com/kukv/br-cluster", "github.com/kukv/zitadel-tf");
    // ブランチ名はタスク名と別に渡す
    tk = tk.with({ name: mustTaskName("feature/login") });
    const br = mustBranch("align-url");
    const c = mustCheckout(tk, "br-cluster");
    const p = tk.planSpawn(c, br);
    // 1 体目
    expect(p.newWorktree).toBe(false);
    expect(p.name.toString()).toBe("br-cluster");
    expect(p.branch).toEqual(br);
    expect(p.worktree).toEqual(c.worktree);
    expect(p.checkout).toEqual(c);

    tk = addPlanned(tk, p);
    const p2 = tk.planSpawn(mustCheckout(tk, fspathtest.path("/ghq/github.com/kukv/br-cluster")), br);
    // 2 体目
    expect(p2.newWorktree).toBe(true);
    expect(p2.name.toString()).toBe("br-cluster-2");
    expect(p2.branch.toString()).toBe("align-url-2");
    expect(p2.worktree).toEqual(tk.dir.join("br-cluster-2"));
    expect(p2.checkout).toEqual(c);

    tk = addPlanned(tk, p2);
    const p3 = tk.planSpawn(c, br);
    // 3 体目
    expect(p3.name.toString()).toBe("br-cluster-3");
    expect(p3.branch.toString()).toBe("align-url-3");

    // 別のチェックアウトはまだ誰も使っていない
    const z = mustCheckout(tk, "zitadel-tf");
    const pz = tk.planSpawn(z, br);
    expect(pz.newWorktree).toBe(false);
    expect(pz.name.toString()).toBe("zitadel-tf");
    expect(pz.worktree).toEqual(z.worktree);
  });
});

describe("TestPlanSpawnSkipsTakenNames", () => {
  test("PlanSpawnSkipsTakenNames", () => {
    // br-cluster-2 という名前のリポがあれば、2 体目は br-cluster-3 にする
    let tk = orchestratedTask("github.com/kukv/br-cluster", "github.com/kukv/br-cluster-2");
    const c = mustCheckout(tk, "br-cluster");
    tk = addPlanned(tk, tk.planSpawn(c, mustBranch("feature/x")));
    const p2 = tk.planSpawn(c, mustBranch("feature/x"));
    expect(p2.name.toString()).toBe("br-cluster-3");
    expect(p2.branch.toString()).toBe("feature/x-3");
    expect(p2.worktree).toEqual(tk.dir.join("br-cluster-3"));
  });
});

describe("TestPlanSpawnSkipsNamesIgnoringCase", () => {
  test("PlanSpawnSkipsNamesIgnoringCase", () => {
    // macOS のファイルシステムは大文字と小文字を区別しないので、Br-Cluster-2 があれば br-cluster-2 も使えない
    let tk = orchestratedTask("github.com/kukv/br-cluster", "github.com/kukv/Br-Cluster-2");
    const c = mustCheckout(tk, "br-cluster");
    tk = addPlanned(tk, tk.planSpawn(c, mustBranch("feature/x")));
    expect(tk.planSpawn(c, mustBranch("feature/x")).name.toString()).toBe("br-cluster-3");
  });
});

describe("TestPlanSpawnRejects", () => {
  test("PlanSpawnRejects", () => {
    let tk = orchestratedTask("github.com/kukv/br-cluster");
    const c = mustCheckout(tk, "br-cluster");
    for (let i = 0; i < task.maxAgents; i++) {
      tk = addPlanned(tk, tk.planSpawn(c, mustBranch("feature/x")));
    }
    // 6 体目
    expect(() => tk.planSpawn(c, mustBranch("feature/x"))).toThrow(ConflictError);
    expect(() => tk.planSpawn(c, mustBranch("feature/x"))).toThrow("いまの状態ではできません: エージェントは 5 体までです");

    const solo = task.createSolo(task.newID(), newWorkspace(), mustTaskName("x"), newAgent("tsumugi"));
    expect(() => solo.planSpawn(c, mustBranch("feature/x"))).toThrow(ConflictError);
    expect(() => solo.planSpawn(c, mustBranch("feature/x"))).toThrow(
      "いまの状態ではできません: ソロのタスクにはエージェントを増やせません",
    );
  });
});

describe("TestAddAgent", () => {
  test("AddAgent", () => {
    const tk = orchestratedTask("github.com/kukv/br-cluster");
    const p = tk.planSpawn(mustCheckout(tk, "br-cluster"), mustBranch("feature/x"));
    const a = agent.newAgent(agent.newID(), p.name, p.checkout.repo, p.checkout.repoDir, p.worktree, p.branch, p.checkout.base);
    let got = tk.addAgent(a);
    expect(got.agents).toHaveLength(1);
    expect(tk.agents).toHaveLength(0);

    const dup = agent.newAgent(agent.newID(), p.name, p.checkout.repo, p.checkout.repoDir, p.worktree, p.branch, p.checkout.base);
    // 同じ名前
    expect(() => got.addAgent(dup)).toThrow(ConflictError);
    expect(() => got.addAgent(dup)).toThrow("いまの状態ではできません: エージェントの名前 br-cluster はもう使われています");
    // オーケストレーターと同じ名前
    expect(() => got.addAgent(newAgent("orchestrator"))).toThrow(ConflictError);

    for (const n of ["b", "c", "d", "e"]) {
      got = got.addAgent(newAgent(n));
    }
    // 6 体目
    expect(() => got.addAgent(newAgent("f"))).toThrow(ConflictError);
  });
});
