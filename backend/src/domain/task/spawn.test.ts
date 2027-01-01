import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as agent from "../agent/agent";
import { ConflictError } from "../errors";
import * as model from "../model/model";
import {
  addPlanned,
  mustBranch,
  mustCheckout,
  mustTaskName,
  newAgent,
  newWorkspace,
  leadTask,
  legacySolo,
} from "./helpers.test";
import * as task from "./task";

describe("TestPlanSpawn", () => {
  test("PlanSpawn", () => {
    let tk = leadTask("github.com/kukv/aurora", "github.com/kukv/warden-tf");
    // ブランチ名はタスク名と別に渡す
    tk = tk.with({ name: mustTaskName("feature/login") });
    const br = mustBranch("align-url");
    const c = mustCheckout(tk, "aurora");
    const p = task.planSpawn(tk, c, br, false);
    // 1 体目
    expect(p.newWorktree).toBe(false);
    expect(p.name.toString()).toBe("aurora");
    expect(p.branch).toEqual(br);
    expect(p.worktree).toEqual(c.worktree);
    expect(p.checkout).toEqual(c);

    tk = addPlanned(tk, p);
    const p2 = task.planSpawn(tk, mustCheckout(tk, fspathtest.path("/ghq/github.com/kukv/aurora")), br, false);
    // 2 体目
    expect(p2.newWorktree).toBe(true);
    expect(p2.name.toString()).toBe("aurora-2");
    expect(p2.branch.toString()).toBe("align-url-2");
    expect(p2.worktree).toEqual(tk.dir.join("aurora-2"));
    expect(p2.checkout).toEqual(c);

    tk = addPlanned(tk, p2);
    const p3 = task.planSpawn(tk, c, br, false);
    // 3 体目
    expect(p3.name.toString()).toBe("aurora-3");
    expect(p3.branch.toString()).toBe("align-url-3");

    // 別のチェックアウトはまだ誰も使っていない
    const z = mustCheckout(tk, "warden-tf");
    const pz = task.planSpawn(tk, z, br, false);
    expect(pz.newWorktree).toBe(false);
    expect(pz.name.toString()).toBe("warden-tf");
    expect(pz.worktree).toEqual(z.worktree);
  });
});

describe("TestPlanSpawnSkipsTakenNames", () => {
  test("PlanSpawnSkipsTakenNames", () => {
    // aurora-2 という名前のリポがあれば、2 体目は aurora-3 にする
    let tk = leadTask("github.com/kukv/aurora", "github.com/kukv/aurora-2");
    const c = mustCheckout(tk, "aurora");
    tk = addPlanned(tk, task.planSpawn(tk, c, mustBranch("feature/x"), false));
    const p2 = task.planSpawn(tk, c, mustBranch("feature/x"), false);
    expect(p2.name.toString()).toBe("aurora-3");
    expect(p2.branch.toString()).toBe("feature/x-3");
    expect(p2.worktree).toEqual(tk.dir.join("aurora-3"));
  });
});

describe("TestPlanSpawnSkipsNamesIgnoringCase", () => {
  test("PlanSpawnSkipsNamesIgnoringCase", () => {
    // macOS のファイルシステムは大文字と小文字を区別しないので、Aurora-2 があれば aurora-2 も使えない
    let tk = leadTask("github.com/kukv/aurora", "github.com/kukv/Aurora-2");
    const c = mustCheckout(tk, "aurora");
    tk = addPlanned(tk, task.planSpawn(tk, c, mustBranch("feature/x"), false));
    expect(task.planSpawn(tk, c, mustBranch("feature/x"), false).name.toString()).toBe("aurora-3");
  });
});

describe("TestPlanSpawnRejects", () => {
  test("PlanSpawnRejects", () => {
    let tk = leadTask("github.com/kukv/aurora");
    const c = mustCheckout(tk, "aurora");
    for (let i = 0; i < task.maxAgents; i++) {
      tk = addPlanned(tk, task.planSpawn(tk, c, mustBranch("feature/x"), false));
    }
    // 上限の次の 1 体
    expect(() => task.planSpawn(tk, c, mustBranch("feature/x"), false)).toThrow(ConflictError);
    expect(() => task.planSpawn(tk, c, mustBranch("feature/x"), false)).toThrow(
      "いまの状態ではできません: エージェントは 10 体までです。終わったエージェントをクローズすると空きます",
    );

    const solo = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), newAgent("tsumugi"));
    expect(() => task.planSpawn(solo, c, mustBranch("feature/x"), false)).toThrow(ConflictError);
    expect(() => task.planSpawn(solo, c, mustBranch("feature/x"), false)).toThrow(
      "いまの状態ではできません: ソロのタスクにはエージェントを増やせません",
    );
  });
});

// requireSpawnable は、リポを足す前に分かる理由(ブランチ名の決まりと上限)で断り、使うブランチ名を返す。
describe("TestRequireSpawnable", () => {
  test("決まっていなければ渡した名前、決まっていれば決まった名前を返す", () => {
    const tk = leadTask("github.com/kukv/aurora");
    expect(task.requireSpawnable(tk, mustBranch("align-url"))).toEqual(mustBranch("align-url"));
    const decided = tk.with({ branch: mustBranch("align-url") });
    expect(task.requireSpawnable(decided, undefined)).toEqual(mustBranch("align-url"));
  });

  test("エージェントが上限までいれば ConflictError", () => {
    let tk = leadTask("github.com/kukv/aurora");
    for (let i = 0; i < task.maxAgents; i++) tk = task.addAgent(tk, newAgent(`a${i}`));
    expect(() => task.requireSpawnable(tk, mustBranch("align-url"))).toThrow(
      "いまの状態ではできません: エージェントは 10 体までです。終わったエージェントをクローズすると空きます",
    );
  });
});

describe("TestAddAgent", () => {
  test("AddAgent", () => {
    const tk = leadTask("github.com/kukv/aurora");
    const p = task.planSpawn(tk, mustCheckout(tk, "aurora"), mustBranch("feature/x"), false);
    const a = agent.newAgent(
      agent.newID(),
      p.name,
      p.checkout.repo,
      p.checkout.repoDir,
      p.worktree,
      p.branch,
      p.checkout.base,
      "approved",
    );
    let got = task.addAgent(tk, a);
    expect(got.agents).toHaveLength(1);
    expect(tk.agents).toHaveLength(0);

    const dup = agent.newAgent(
      agent.newID(),
      p.name,
      p.checkout.repo,
      p.checkout.repoDir,
      p.worktree,
      p.branch,
      p.checkout.base,
      "approved",
    );
    // 同じ名前
    expect(() => task.addAgent(got, dup)).toThrow(ConflictError);
    expect(() => task.addAgent(got, dup)).toThrow(
      "いまの状態ではできません: エージェントの名前 aurora はもう使われています",
    );
    // リードと同じ名前
    expect(() => task.addAgent(got, newAgent("lead"))).toThrow(ConflictError);

    for (let i = got.agents.length; i < task.maxAgents; i++) {
      got = task.addAgent(got, newAgent(`a${i}`));
    }
    // 上限の次の 1 体
    expect(() => task.addAgent(got, newAgent("f"))).toThrow(ConflictError);
  });
});

describe("TestSpawnSkipsTouchedCheckout", () => {
  test("リードが触ったチェックアウトは、使われていなくても渡さない", () => {
    const tk = leadTask("github.com/kukv/aurora", "github.com/kukv/nimbus");
    const c = mustCheckout(tk, "nimbus");
    const p = task.planSpawn(tk, c, mustBranch("fix-login"), true);
    expect(p.newWorktree).toBe(true);
    expect(p.name.toString()).toBe("nimbus-2");
    expect(p.branch.toString()).toBe("fix-login-2");
    expect(p.worktree).toEqual(tk.dir.join("nimbus-2"));
    expect(p.checkout).toEqual(c);
  });
});

describe("アーカイブしたタスク", () => {
  test("エージェントを増やせず、戻すと増やせる", () => {
    const tk = leadTask("github.com/kukv/aurora");
    const br = mustBranch("align-url");
    expect(() => task.requireSpawnable(tk.archive(), br)).toThrow(
      new ConflictError("アーカイブ済みのタスクです").message,
    );
    expect(tk.archive().restore()).toEqual(tk);
    expect(task.requireSpawnable(tk.archive().restore(), br)).toEqual(br);
  });
});

describe("選択", () => {
  const choice = (id: string) => new model.Choice({ ai: "claude", model: model.newID(id), effort: "high" });

  test("増やしたエージェントは自分の選択を持ち、これから作るエージェント用の選択を変えても変わらない", () => {
    const a = newAgent("a1").withChoice(choice("opus"));
    const tk = task.addAgent(leadTask().chooseSpawn("auto"), a);
    expect(tk.agent(a.id).choice).toEqual(choice("opus"));
    expect(tk.chooseSpawn(choice("haiku")).agent(a.id).choice).toEqual(choice("opus"));
  });

  test("1 体の選択を変えても、ほかのメンバーとこれから作るエージェントは変わらない", () => {
    const [a, b] = [newAgent("a1"), newAgent("a2")];
    const tk = task.addAgent(task.addAgent(leadTask(), a), b);
    const got = tk.choose(a.id, choice("opus"));
    expect(got.agent(a.id).choice).toEqual(choice("opus"));
    expect(got.choose(a.id, model.defaultChoice)).toEqual(tk);
  });
});
