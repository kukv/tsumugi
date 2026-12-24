import { describe, expect, test } from "bun:test";
import * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import {
  abs,
  at,
  branchedTask,
  brClusterRepoDir,
  caught,
  type Env,
  first,
  messageOf,
  newEnv,
  path,
  promotedUndecided,
  soloRepoDir,
  soloWorktree,
  taskBranch,
  unbranchedSolo,
  yieldToOthers,
} from "./helpers.test";

describe("TestCutBranch", () => {
  test("CutBranch", async () => {
    const e = newEnv();
    const tk = await unbranchedSolo(e);
    const id = first(tk.agents).id;
    const br = branch.newName("align-url");

    expect(await e.svc.cutBranch(tk.id, id, br)).toEqual(br);
    const sw = e.git.called("SwitchCreate");
    expect(sw.length).toBe(1);
    expect(first(sw).path).toEqual(abs(soloWorktree));
    expect(first(sw).branch).toEqual(br);
    // mu の中なので、ネットワークには触れない
    expect(e.git.methods()).toEqual(["BranchExists", "SwitchCreate"]);
    const saved = await e.tasks.find(tk.id);
    expect(saved.branch).toEqual(br);
    expect(first(saved.agents).branch).toEqual(br);
    expect(first(saved.agents).id).toEqual(id);
    expect(e.pub.events()).toEqual([{ type: "TaskChanged", task: tk.id }]);
  });
});

// 昇格したタスクで別のリポが先に名前を決めたあとも、元のエージェントは同じ名前で切れる。
// 決めたリポにはもう同じ名前のブランチがあるので、確かめるのは自分のリポだけにする。
describe("TestCutBranchAfterDecidedElsewhere", () => {
  test("CutBranchAfterDecidedElsewhere", async () => {
    const e = newEnv();
    const tk = await promotedUndecided(e);
    const br = branch.newName("align-url");
    await e.svc.spawn(tk.id, "br-cluster", br);
    e.git.calls = [];

    expect(await e.svc.cutBranch(tk.id, first(tk.agents).id, br)).toEqual(br);
    const be = e.git.called("BranchExists");
    expect(be.length).toBe(1);
    expect(first(be).repoDir).toEqual(abs(soloRepoDir));
    expect(first(be).branch).toEqual(br);
  });
});

describe("TestCutBranchRejects", () => {
  const align = branch.newName("align-url");
  const cases: { name: string; setup: (e: Env) => Promise<task.Task>; proposed: string; msg: string }[] = [
    {
      name: "もうブランチがある",
      setup: branchedTask,
      proposed: "align-url",
      msg: "もうブランチ fix-login にいます。このまま作業してください",
    },
    {
      name: "同じ名前のブランチが自分のリポにある",
      setup: (e) => {
        e.git.addBranch(abs(soloRepoDir), align);
        return unbranchedSolo(e);
      },
      proposed: "align-url",
      msg: `同じ名前のブランチが ${path(soloRepoDir)} にすでにあります: align-url。別の名前で呼び直してください`,
    },
    {
      name: "決まっている名前のブランチが自分のリポにある",
      setup: async (e) => {
        const tk = await promotedUndecided(e);
        await e.svc.spawn(tk.id, "br-cluster", align);
        e.git.addBranch(abs(soloRepoDir), align);
        return tk;
      },
      proposed: "align-url",
      msg: `同じ名前のブランチが ${path(soloRepoDir)} にすでにあります: align-url。このタスクのブランチ名は決まっているので、利用者に知らせてください`,
    },
    {
      name: "名前を決めるとき、同じ名前のブランチがタスクのほかのリポにある",
      setup: (e) => {
        e.git.addBranch(abs(brClusterRepoDir), align);
        return promotedUndecided(e);
      },
      proposed: "align-url",
      msg: `同じ名前のブランチが ${path(brClusterRepoDir)} にすでにあります: align-url。別の名前で呼び直してください`,
    },
    {
      name: "別のリポで先に決まった名前と違う",
      setup: async (e) => {
        const tk = await promotedUndecided(e);
        await e.svc.spawn(tk.id, "br-cluster", align);
        return tk;
      },
      proposed: "other",
      msg: "このタスクのブランチ名は align-url に決まっています",
    },
  ];
  for (const tc of cases) {
    test(tc.name, async () => {
      const e = newEnv();
      const tk = await tc.setup(e);
      e.git.calls = [];
      const before = await e.tasks.find(tk.id);
      const events = e.pub.events().length;

      const err = await caught(e.svc.cutBranch(tk.id, first(tk.agents).id, branch.newName(tc.proposed)));
      expect(err).toBeInstanceOf(ConflictError);
      expect(messageOf(err)).toBe(`いまの状態ではできません: ${tc.msg}`);
      expect(e.git.called("SwitchCreate")).toEqual([]);
      expect(e.pub.events().length).toBe(events);
      const after = await e.tasks.find(tk.id);
      expect(after.branch).toEqual(before.branch);
      expect(first(after.agents).branch).toEqual(first(before.agents).branch);
    });
  }
});

describe("TestCutBranchRollsBackOnSaveFailure", () => {
  test("CutBranchRollsBackOnSaveFailure", async () => {
    const e = newEnv();
    const tk = await unbranchedSolo(e);
    const id = first(tk.agents).id;
    const br = branch.newName("align-url");
    const updateErr = new Error("update failed");
    e.tasks.updateErr = updateErr;

    expect(await caught(e.svc.cutBranch(tk.id, id, br))).toBe(updateErr);
    // エージェントが使っている worktree なので、origin/<base> に戻す Detach は使わない
    expect(e.git.methods()).toEqual(["BranchExists", "SwitchCreate", "UndoSwitchCreate"]);
    const undo = at(e.git.calls, 2);
    expect(undo.path).toEqual(abs(soloWorktree));
    expect(undo.branch).toEqual(br);
    expect((await taskBranch(e, tk.id)).isZero()).toBe(true);
    expect(e.pub.events()).toEqual([]);

    e.tasks.updateErr = undefined;
    expect(await e.svc.cutBranch(tk.id, id, br)).toEqual(br);
  });
});

// 直列でなければ、spawn と cutBranch が別々の名前でブランチを切る。
describe("TestCutBranchWaitsForInFlightSpawn", () => {
  test("CutBranchWaitsForInFlightSpawn", async () => {
    const e = newEnv();
    const tk = await promotedUndecided(e);
    const align = branch.newName("align-url");

    let cut: Promise<unknown> | undefined;
    e.git.fail = async (c) => {
      if (c.method === "SwitchCreate" && c.branch.equals(align)) {
        // 投げたものを値で受け、あとで確かめる(捕まえ損ねた rejection を残さない)
        cut = e.svc.cutBranch(tk.id, first(tk.agents).id, branch.newName("other")).then(
          () => undefined,
          (err: unknown) => err,
        );
        // 直列なら cutBranch は待たされるので、ここで一度譲ってから続ける
        await yieldToOthers();
      }
      return undefined;
    };
    await e.svc.spawn(tk.id, "br-cluster", align);
    expect(cut).toBeDefined();
    expect(await cut).toBeInstanceOf(ConflictError);
    expect(e.git.called("SwitchCreate").length).toBe(1);
  });
});
