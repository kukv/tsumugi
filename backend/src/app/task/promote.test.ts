import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import {
  abs,
  at,
  branchedTask,
  brClusterRepoDir,
  caught,
  checkoutNames,
  type Env,
  first,
  fixLogin,
  messageOf,
  newEnv,
  orchestratorOf,
  path,
  paths,
  promoteInput,
  requireStillSolo,
  soloWorktree,
  unbranchedSolo,
  within,
} from "./helpers.test";
import { FetchFailedError, NeedBaseError } from "./service";

describe("TestPromote", () => {
  test("Promote", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);

    const got = await e.svc.promote(promoteInput(tk.id, brClusterRepoDir));
    expect(got.isOrchestrated()).toBe(true);
    const o = orchestratorOf(got);
    expect(o.worktree).toEqual(tk.dir);
    expect(agent.isOrchestrator(o.role)).toBe(true);
    expect(checkoutNames(got.checkouts)).toEqual(["tsumugi", "br-cluster"]);
    // ソロのエージェントはそのまま配下に入る
    expect(got.agents.map((a) => a.id)).toEqual([first(tk.agents).id]);
    const saved = await e.tasks.find(tk.id);
    expect(saved.isOrchestrated()).toBe(true);
    expect(orchestratorOf(saved).id).toEqual(o.id);
    expect(saved.checkouts.length).toBe(2);
    expect(e.pub.events()).toEqual([{ type: "TaskChanged", task: tk.id }]);

    // 足すリポだけを検査し、detached の worktree を作る。ソロの worktree には SwitchCreate も Detach もしない
    expect(e.git.methods()).toEqual(["Fetch", "DefaultBranch", "BranchExists", "AddDetachedWorktree"]);
    const repoDir = abs(brClusterRepoDir);
    for (const c of e.git.calls.slice(0, 3)) {
      expect(c.repoDir).toEqual(repoDir);
    }
    expect(at(e.git.calls, 2).branch).toEqual(tk.branch);
    const add = at(e.git.calls, 3);
    expect(add.repoDir).toEqual(repoDir);
    expect(add.path.toString()).toBe(path("/ws/alpha/tasks/fix-login/br-cluster"));
    expect(add.branch.toString()).toBe("main");
  });
});

describe("TestPromoteWithoutRepos", () => {
  test("PromoteWithoutRepos", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const got = await e.svc.promote(promoteInput(tk.id));
    expect(e.git.calls).toEqual([]);
    expect(got.isOrchestrated()).toBe(true);
    expect(checkoutNames(got.checkouts)).toEqual(["tsumugi"]);
    expect(e.pub.events()).toEqual([{ type: "TaskChanged", task: tk.id }]);
  });
});

describe("TestPromoteTwiceConflicts", () => {
  test("昇格したタスク", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    await e.svc.promote(promoteInput(tk.id));

    const err = await caught(e.svc.promote(promoteInput(tk.id, brClusterRepoDir)));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toContain("もうオーケストレーターがいます");
    // fetch の前に断る
    expect(e.git.calls).toEqual([]);
    expect(e.pub.events().length).toBe(1);
  });

  test("fetch の最中に昇格した", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);

    // 1 つ目の fetch の最中に、2 つ目(足すリポ 0 個)を通す。fetch を mu の中でしていれば 2 つ目は待たされる
    let fetched = false;
    e.git.fail = async (c) => {
      if (c.method !== "Fetch" || fetched) return undefined;
      fetched = true;
      await within(e.svc.promote(promoteInput(tk.id)), 2000, "fetch のあいだ、ほかの昇格が待たされた");
      return undefined;
    };

    const err = await caught(e.svc.promote(promoteInput(tk.id, brClusterRepoDir)));
    expect(err).toBeInstanceOf(ConflictError);
    // mu を取ってから引き直して断り、worktree を作らない
    expect(e.git.called("AddDetachedWorktree")).toEqual([]);
    const saved = await e.tasks.find(tk.id);
    expect(saved.isOrchestrated()).toBe(true);
    expect(checkoutNames(saved.checkouts)).toEqual(["tsumugi"]);
    expect(e.pub.events().length).toBe(1);
  });
});

describe("TestPromoteRollbackKeepsSoloWorktree", () => {
  const brCluster = abs("/ws/alpha/tasks/fix-login/br-cluster");
  const structure = abs("/ws/alpha/tasks/fix-login/structure");
  const added = [brClusterRepoDir, "/ghq/github.com/kukv/structure"];

  // requireSoloKept は、タスクのディレクトリとソロの worktree を消していないことを確かめる。
  async function requireSoloKept(e: Env, tk: task.Task): Promise<void> {
    expect(e.dirs.removed).not.toContainEqual(tk.dir);
    expect(e.dirs.removed).not.toContainEqual(abs(soloWorktree));
    expect(e.dirs.has(tk.dir)).toBe(true);
    expect(e.dirs.has(abs(soloWorktree))).toBe(true);
    expect(paths(e.git.called("RemoveWorktree"))).not.toContainEqual(abs(soloWorktree));
    await requireStillSolo(e, tk.id);
  }

  test("2 つ目の worktree が作れない", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const boom = new Error("worktree add failed");
    let failing = true;
    e.git.fail = (c) => {
      if (failing && c.method === "AddDetachedWorktree" && c.path.equals(structure)) {
        // git が途中までディレクトリを作って失敗した
        e.dirs.add(structure);
        return boom;
      }
      return undefined;
    };

    expect(await caught(e.svc.promote(promoteInput(tk.id, ...added)))).toBe(boom);
    // 作れた 1 つ目は worktree ごと消し、失敗した 2 つ目は残ったディレクトリだけを消す
    const rm = e.git.called("RemoveWorktree");
    expect(paths(rm)).toEqual([brCluster]);
    expect(first(rm).force).toBe(true);
    expect(first(rm).repoDir.toString()).toBe(path(brClusterRepoDir));
    expect(e.dirs.removed).toEqual([brCluster, structure]);
    expect(e.dirs.has(structure)).toBe(false);
    await requireSoloKept(e, tk);

    // 残ったディレクトリに断られず、やり直せば昇格できる
    failing = false;
    await e.svc.promote(promoteInput(tk.id, ...added));
  });

  test("保存に失敗した", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const updateErr = new Error("update failed");
    e.tasks.updateErr = updateErr;

    expect(await caught(e.svc.promote(promoteInput(tk.id, ...added)))).toBe(updateErr);
    expect(paths(e.git.called("RemoveWorktree"))).toEqual([brCluster, structure]);
    expect(e.dirs.removed).toEqual([brCluster, structure]);
    await requireSoloKept(e, tk);

    // 足した分を片づけたので、やり直せば同じ置き場所で昇格できる
    e.tasks.updateErr = undefined;
    const got = await e.svc.promote(promoteInput(tk.id, ...added));
    expect(checkoutNames(got.checkouts)).toEqual(["tsumugi", "br-cluster", "structure"]);
  });
});

describe("TestPromotePickErrors", () => {
  const added = [brClusterRepoDir, "/ghq/github.com/kukv/structure"];
  const cases: { name: string; setup: (e: Env) => void; check: (err: unknown) => void }[] = [
    {
      name: "fetch に失敗した",
      setup: (e) => e.git.errs.set("Fetch", new Error("fetch failed")),
      check: (err) => {
        expect(err).toBeInstanceOf(FetchFailedError);
        const ff = err as FetchFailedError;
        expect(ff.repos.map((r) => r.toString())).toEqual([path(at(added, 0)), path(at(added, 1))]);
      },
    },
    {
      name: "デフォルトブランチが分からない",
      setup: (e) => {
        e.git.defaultName = branch.zeroName;
      },
      check: (err) => {
        expect(err).toBeInstanceOf(NeedBaseError);
        expect((err as NeedBaseError).repo.toString()).toBe(path(at(added, 0)));
      },
    },
    {
      name: "タスクのブランチと同じ名前のブランチが足すリポにある",
      setup: (e) => e.git.addBranch(abs("/ghq/github.com/kukv/structure"), fixLogin),
      check: (err) => {
        expect(err).toBeInstanceOf(ConflictError);
        expect(messageOf(err)).toContain(path("/ghq/github.com/kukv/structure"));
      },
    },
    {
      name: "置き場所のディレクトリがある",
      setup: (e) => e.dirs.add(abs("/ws/alpha/tasks/fix-login/structure")),
      check: (err) => {
        expect(err).toBeInstanceOf(ConflictError);
        expect(messageOf(err)).toBe(
          `いまの状態ではできません: 同じ名前のディレクトリがタスクの中にすでにあります: ${path("/ws/alpha/tasks/fix-login/structure")}`,
        );
      },
    },
  ];
  for (const tc of cases) {
    test(tc.name, async () => {
      const e = newEnv();
      const tk = await branchedTask(e);
      tc.setup(e);

      tc.check(await caught(e.svc.promote(promoteInput(tk.id, ...added))));
      // 足すリポだけを fetch し、どれも worktree を作らない
      for (const f of e.git.called("Fetch")) {
        expect(f.repoDir.toString()).not.toBe(path("/ghq/github.com/kukv/tsumugi"));
      }
      expect(e.git.called("AddDetachedWorktree")).toEqual([]);
      await requireStillSolo(e, tk.id);
    });
  }
});

// ブランチ名がまだ決まっていなければ、足すリポのブランチは調べない(決めるときに、足したリポも含めて調べる)。
describe("TestPromoteUndecidedSkipsBranchCheck", () => {
  test("PromoteUndecidedSkipsBranchCheck", async () => {
    const e = newEnv();
    const tk = await unbranchedSolo(e);
    e.git.addBranch(abs(brClusterRepoDir), fixLogin);

    const got = await e.svc.promote(promoteInput(tk.id, brClusterRepoDir));
    expect(got.isOrchestrated()).toBe(true);
    expect(e.git.called("BranchExists")).toEqual([]);
  });
});

describe("TestPromoteChecksBranchDecidedDuringFetch", () => {
  test("PromoteChecksBranchDecidedDuringFetch", async () => {
    const e = newEnv();
    const tk = await unbranchedSolo(e);
    const br = branch.newName("align-url");
    e.git.addBranch(abs(brClusterRepoDir), br);

    // 足すリポの fetch の最中に、ソロのエージェントがブランチを切る
    e.git.fail = async (c) => {
      if (c.method !== "Fetch") return undefined;
      await within(e.svc.cutBranch(tk.id, first(tk.agents).id, br), 2000, "fetch のあいだ、cutBranch が待たされた");
      return undefined;
    };

    const err = await caught(e.svc.promote(promoteInput(tk.id, brClusterRepoDir)));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      `いまの状態ではできません: 同じ名前のブランチが ${path(brClusterRepoDir)} にすでにあります: align-url`,
    );
    expect(e.git.called("AddDetachedWorktree")).toEqual([]);
    const saved = await e.tasks.find(tk.id);
    expect(saved.isSolo()).toBe(true);
    expect(saved.branch).toEqual(br);
  });
});
