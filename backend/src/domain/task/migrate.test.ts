import { describe, expect, test } from "bun:test";
import * as agent from "../agent/agent";
import { ConflictError } from "../errors";
import * as model from "../model/model";
import { agentAt, checkoutNames, migrated, mustBranch, mustCheckout, leadOf, soloTask } from "./helpers.test";
import * as task from "./task";

describe("TestMigrateSolo", () => {
  test("MigrateSolo", () => {
    const solo = soloTask("github.com/kukv/stratus");
    const lead = agent.newLead(agent.newID(), solo.dir);
    const got = task.migrateSolo(solo, lead);
    expect(got.mode).toBe("lead");
    expect(leadOf(got).id).toEqual(lead.id);
    // 元のエージェントはリードにならず、そのまま agents に残る
    expect(got.agents).toEqual(solo.agents);
    // チェックアウトは元のエージェントの worktree だけ
    expect(checkoutNames(got.checkouts)).toEqual(["stratus"]);
    const c = got.checkouts[0];
    const a = agentAt(solo, 0);
    expect(c?.worktree).toEqual(a.worktree);
    expect(c?.base).toEqual(a.base);
    expect(c?.repo).toEqual(a.repo);
    expect(c?.repoDir).toEqual(a.repoDir);
    // リードの worktree は無い(元のエージェントが使っている)
    expect(task.leadCheckouts(got)).toEqual([]);
    expect(got.agentWorktrees()).toEqual([a.worktree]);
    // 元のタスクは変わらない
    expect(solo.mode).toBe("solo");
    expect(solo.checkouts).toHaveLength(0);
    // 2 回目
    expect(() => task.migrateSolo(got, lead)).toThrow(ConflictError);
    expect(() => task.migrateSolo(got, lead)).toThrow("いまの状態ではできません: このタスクにはもうリードがいます");
  });
});

describe("TestMigratedTaskPlansSecondAgent", () => {
  test("MigratedTaskPlansSecondAgent", () => {
    const got = migrated(soloTask("github.com/kukv/stratus"));
    const p = task.planSpawn(got, mustCheckout(got, "stratus"), mustBranch("feature/x"), false);
    expect(p.newWorktree).toBe(true);
    expect(p.name.toString()).toBe("stratus-2");
    expect(p.branch.toString()).toBe("feature/x-2");
  });
});

describe("TestMigrateKeepsTitle", () => {
  test("MigrateKeepsTitle", () => {
    const title = task.parseTitle("ログインの修正");
    const solo = soloTask("github.com/kukv/stratus").rename(title);
    expect(migrated(solo).displayName()).toBe("ログインの修正");
  });
});

test("リードは、タスクのこれから作るエージェント用の選択を使う", () => {
  const choice = new model.Choice({ ai: "claude", model: model.newID("opus"), effort: "high" });
  expect(leadOf(migrated(soloTask("github.com/kukv/stratus").chooseSpawn(choice))).choice).toEqual(choice);
});

test("自動のタスクのリードは、既定で始める", () => {
  expect(leadOf(migrated(soloTask("github.com/kukv/stratus").chooseSpawn("auto"))).choice).toEqual(model.defaultChoice);
});
