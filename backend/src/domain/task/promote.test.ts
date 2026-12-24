import { describe, expect, test } from "bun:test";
import * as agent from "../agent/agent";
import { ConflictError } from "../errors";
import {
  agentAt,
  checkoutNames,
  mustBranch,
  mustCheckout,
  mustPlanAdded,
  orch,
  promoted,
  soloTask,
} from "./helpers.test";
import * as task from "./task";

describe("TestPromote", () => {
  test("Promote", () => {
    const solo = soloTask("github.com/kukv/structure");
    const added = mustPlanAdded(solo, "github.com/kukv/br-cluster");
    const o = agent.newOrchestrator(agent.newID(), solo.dir);
    const got = solo.promote(o, added);
    expect(got.isOrchestrated()).toBe(true);
    expect(orch(got).id).toEqual(o.id);
    expect(got.agents).toHaveLength(1);
    expect(checkoutNames(got.checkouts)).toEqual(["structure", "br-cluster"]);
    // ソロのエージェントのチェックアウト
    const c = got.checkouts[0];
    const a = agentAt(solo, 0);
    expect(c?.worktree).toEqual(a.worktree);
    expect(c?.base).toEqual(a.base);
    expect(c?.repo).toEqual(a.repo);
    expect(c?.repoDir).toEqual(a.repoDir);
    // 元のタスクは変わらない
    expect(solo.isSolo()).toBe(true);
    expect(solo.checkouts).toHaveLength(0);
    // 2 回目
    expect(() => got.promote(o, [])).toThrow(ConflictError);
    expect(() => got.promote(o, [])).toThrow("いまの状態ではできません: このタスクにはもうオーケストレーターがいます");
  });
});

describe("TestRequireSolo", () => {
  test("RequireSolo", () => {
    const solo = soloTask("github.com/kukv/structure");
    expect(() => solo.requireSolo()).not.toThrow();
    expect(() => promoted(solo).requireSolo()).toThrow(ConflictError);
  });
});

describe("TestPromotedTaskPlansSecondAgent", () => {
  test("PromotedTaskPlansSecondAgent", () => {
    const got = promoted(soloTask("github.com/kukv/structure"));
    const p = got.planSpawn(mustCheckout(got, "structure"), mustBranch("feature/x"));
    expect(p.newWorktree).toBe(true);
    expect(p.name.toString()).toBe("structure-2");
    expect(p.branch.toString()).toBe("feature/x-2");
  });
});

describe("TestPromoteKeepsTitle", () => {
  test("PromoteKeepsTitle", () => {
    const title = task.newTitle("ログインの修正");
    const solo = soloTask("github.com/kukv/structure").rename(title);
    expect(promoted(solo).displayName()).toBe("ログインの修正");
  });
});
