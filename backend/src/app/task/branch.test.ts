import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import * as task from "../../domain/task/task";
import {
  abs,
  at,
  branchedTask,
  auroraRepoDir,
  caught,
  type Env,
  first,
  fixLogin,
  messageOf,
  newEnv,
  leadTask,
  path,
  agentUndecided,
  soloRepoDir,
  soloWorktree,
  taskBranch,
  title,
  unbranchedAgent,
  yieldToOthers,
} from "./helpers.test";

describe("TestCutBranch", () => {
  test("CutBranch", async () => {
    const e = newEnv();
    const tk = await unbranchedAgent(e);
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
    const tk = await agentUndecided(e);
    const br = branch.newName("align-url");
    await e.svc.spawn(tk.id, "aurora", br, title, true);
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
        return unbranchedAgent(e);
      },
      proposed: "align-url",
      msg: `同じ名前のブランチが ${path(soloRepoDir)} にすでにあります: align-url。別の名前で呼び直してください`,
    },
    {
      name: "決まっている名前のブランチが自分のリポにある",
      setup: async (e) => {
        const tk = await agentUndecided(e);
        await e.svc.spawn(tk.id, "aurora", align, title, true);
        e.git.addBranch(abs(soloRepoDir), align);
        return tk;
      },
      proposed: "align-url",
      msg: `同じ名前のブランチが ${path(soloRepoDir)} にすでにあります: align-url。このタスクのブランチ名は決まっているので、利用者に知らせてください`,
    },
    {
      name: "名前を決めるとき、同じ名前のブランチがタスクのほかのリポにある",
      setup: (e) => {
        e.git.addBranch(abs(auroraRepoDir), align);
        return agentUndecided(e);
      },
      proposed: "align-url",
      msg: `同じ名前のブランチが ${path(auroraRepoDir)} にすでにあります: align-url。別の名前で呼び直してください`,
    },
    {
      name: "別のリポで先に決まった名前と違う",
      setup: async (e) => {
        const tk = await agentUndecided(e);
        await e.svc.spawn(tk.id, "aurora", align, title, true);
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
    const tk = await unbranchedAgent(e);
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
    const tk = await agentUndecided(e);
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
    await e.svc.spawn(tk.id, "aurora", align, title, true);
    expect(cut).toBeDefined();
    expect(await cut).toBeInstanceOf(ConflictError);
    expect(e.git.called("SwitchCreate").length).toBe(1);
  });
});

// leadTaskFor は aurora をエージェントが使い、stratus はどのエージェントにも渡していない(リードの worktree の)タスクを返す。
// branch を渡せばタスクのブランチ名をそれに決める。
async function leadTaskFor(e: Env, b: branch.Name = branch.zeroName): Promise<task.Task> {
  const tk = await leadTask(e);
  if (!b.isZero()) {
    await e.svc.spawn(tk.id, "aurora", b, title, true);
  }
  e.git.calls = [];
  return e.tasks.find(tk.id);
}

describe("TestCutLeadBranch", () => {
  const stratus = agent.newName("stratus");

  test("名前が決まっていなければ、全リポで空いているかを確かめて決める", async () => {
    const e = newEnv();
    const tk = await leadTaskFor(e);
    const wt = task.findCheckout(tk, "stratus").worktree;
    const events = e.pub.events().length;

    expect(await e.svc.cutLeadBranch(tk.id, stratus, fixLogin)).toEqual(fixLogin);
    expect(e.git.methods()).toEqual(["BranchExists", "BranchExists", "SwitchCreate"]);
    expect(e.git.called("BranchExists").map((c) => c.repoDir)).toEqual([...task.repoDirs(tk)]);
    const sw = first(e.git.called("SwitchCreate"));
    expect(sw.path).toEqual(wt);
    expect(sw.branch).toEqual(fixLogin);
    const saved = await e.tasks.find(tk.id);
    expect(saved.branch).toEqual(fixLogin);
    expect(task.findCheckout(saved, "stratus").branch).toEqual(fixLogin);
    expect(e.pub.events().slice(events)).toEqual([{ type: "TaskChanged", task: tk.id }]);
  });

  test("名前が決まっていれば、自分のリポだけを確かめる", async () => {
    const e = newEnv();
    const align = branch.newName("align-url");
    const tk = await leadTaskFor(e, align);

    expect(await e.svc.cutLeadBranch(tk.id, stratus, align)).toEqual(align);
    const be = e.git.called("BranchExists");
    expect(be.length).toBe(1);
    expect(first(be).repoDir).toEqual(task.findCheckout(tk, "stratus").repoDir);
    const saved = await e.tasks.find(tk.id);
    expect(saved.branch).toEqual(align);
    expect(task.findCheckout(saved, "stratus").branch).toEqual(align);
  });

  test("保存に失敗したら、切ったブランチを消して detached に戻す", async () => {
    const e = newEnv();
    const tk = await leadTaskFor(e);
    const updateErr = new Error("update failed");
    e.tasks.updateErr = updateErr;
    const events = e.pub.events().length;

    expect(await caught(e.svc.cutLeadBranch(tk.id, stratus, fixLogin))).toBe(updateErr);
    // 未コミットの変更を残すため、origin/<base> に戻す Detach は使わない
    expect(e.git.methods()).toEqual(["BranchExists", "BranchExists", "SwitchCreate", "UndoSwitchCreate"]);
    const undo = at(e.git.calls, 3);
    expect(undo.path).toEqual(task.findCheckout(tk, "stratus").worktree);
    expect(undo.branch).toEqual(fixLogin);
    const saved = await e.tasks.find(tk.id);
    expect(saved.branch.isZero()).toBe(true);
    expect(task.findCheckout(saved, "stratus").branch.isZero()).toBe(true);
    expect(e.pub.events().length).toBe(events);

    // 同じ名前で切り直せる
    e.tasks.updateErr = undefined;
    expect(await e.svc.cutLeadBranch(tk.id, stratus, fixLogin)).toEqual(fixLogin);
  });
});

describe("TestCutLeadBranchAgent", () => {
  test("エージェントの worktree には切れない", async () => {
    const e = newEnv();
    const tk = await leadTaskFor(e, fixLogin);
    const events = e.pub.events().length;

    const err = await caught(e.svc.cutLeadBranch(tk.id, agent.newName("aurora"), fixLogin));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      "いまの状態ではできません: aurora はエージェントが使っているので、ブランチを持たせられません",
    );
    expect(e.git.calls).toEqual([]);
    expect(e.pub.events().length).toBe(events);
  });
});
