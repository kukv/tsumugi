import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError, ValidationError } from "../../domain/errors";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import type { Event } from "../events";
import {
  abs,
  at,
  auroraRepoDir,
  caught,
  choices,
  createdTask,
  type Env,
  first,
  fixLogin,
  messageOf,
  newEnv,
  leadTask,
  leadOf,
  path,
  spawn,
  taskBranch,
  title,
  yieldToOthers,
} from "./helpers.test";
import { Service } from "./service";
import * as tasktest from "./tasktest/fake";

// 使い回すときに SwitchCreate まで呼ぶもの(タスクのリポは 2 つ)。
const reuseCalls = ["BranchExists", "BranchExists", "RemoteCommit", "HeadCommit", "Dirtiness", "SwitchCreate"];

describe("TestSpawnFindsCheckoutByAbsolutePath", () => {
  test("SpawnFindsCheckoutByAbsolutePath", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: choices("/src/api", "/work/web") };
    const tk = await createdTask(e);

    const a = await spawn(e, tk.id, path("/work/web"));
    expect(a.repoDir).toEqual(abs("/work/web"));
    expect(a.worktree).toEqual(tk.dir.join("web"));
    // 表示名は付けたまま保存し、名前は worktree のディレクトリの名前のまま
    expect(a.name.toString()).toBe("web");
    expect((await e.tasks.find(tk.id)).agent(a.id).displayName()).toBe(title.toString());
  });
});

describe("TestSpawnReusesCheckoutThenAddsWorktree", () => {
  test("SpawnReusesCheckoutThenAddsWorktree", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const changed: Event = { type: "TaskChanged", task: tk.id };

    // 1 回目: 誰も使っていないチェックアウトを使い、渡した名前のブランチを作る
    const a1 = await spawn(e, tk.id, "aurora");
    // 名前を決める 1 回目は、全部のリポに同じ名前のブランチが無いことを確かめる。リードが触っていないかも確かめる
    expect(e.git.methods()).toEqual([...reuseCalls, "HeadCommit"]);
    expect(at(e.git.calls, 3).path.toString()).toBe(path("/ws/alpha/tasks/fix-login/aurora"));
    const sw1 = at(e.git.calls, 5);
    expect(sw1.path.toString()).toBe(path("/ws/alpha/tasks/fix-login/aurora"));
    expect(sw1.branch).toEqual(fixLogin);
    expect(a1.name.toString()).toBe("aurora");
    expect(a1.role === "agent").toBe(true);
    expect(a1.worktree.toString()).toBe(path("/ws/alpha/tasks/fix-login/aurora"));
    expect(a1.branch).toEqual(fixLogin);
    expect(a1.base.toString()).toBe("main");
    expect(a1.repoDir.toString()).toBe(path("/ghq/github.com/kukv/aurora"));
    expect(a1.repo.toString()).toBe(path("/ghq/github.com/kukv/aurora"));
    expect(e.pub.events()).toEqual([changed]);

    // 2 回目: フルパスでも引け、新しい worktree <タスク>/aurora-2 とブランチ <タスク名>-2 を作る
    e.git.calls = [];
    const a2 = await spawn(e, tk.id, path("/ghq/github.com/kukv/aurora"));
    expect(e.git.methods()).toEqual(["BranchExists", "AddDetachedWorktree", "SwitchCreate"]);
    const br2 = branch.newName("fix-login-2");
    const be = at(e.git.calls, 0);
    expect(be.repoDir.toString()).toBe(path("/ghq/github.com/kukv/aurora"));
    expect(be.branch).toEqual(br2);
    const add = at(e.git.calls, 1);
    expect(add.repoDir.toString()).toBe(path("/ghq/github.com/kukv/aurora"));
    expect(add.path.toString()).toBe(path("/ws/alpha/tasks/fix-login/aurora-2"));
    expect(add.branch?.toString()).toBe("main");
    const sw2 = at(e.git.calls, 2);
    expect(sw2.path.toString()).toBe(path("/ws/alpha/tasks/fix-login/aurora-2"));
    expect(sw2.branch).toEqual(br2);
    expect(a2.name.toString()).toBe("aurora-2");
    expect(a2.branch).toEqual(br2);
    expect(a2.id.equals(a1.id)).toBe(false);
    expect(e.pub.events()).toEqual([changed, changed]);
    const saved = await e.tasks.find(tk.id);
    expect(saved.agents.map((a) => a.id)).toEqual([a1.id, a2.id]);
  });
});

describe("TestSpawnSkipsTakenNumbers", () => {
  test("ブランチか worktree の置き場が使われていれば、両方が空いている番号まで進む", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    e.git.addBranch(abs("/ghq/github.com/kukv/aurora"), branch.newName("fix-login-2"));
    const left = tk.dir.join("aurora-3");
    e.dirs.add(left);

    const a = await spawn(e, tk.id, "aurora");
    expect(a.name.toString()).toBe("aurora-4");
    expect(a.branch).toEqual(branch.newName("fix-login-4"));
    expect(a.worktree).toEqual(tk.dir.join("aurora-4"));
    expect(e.git.called("AddDetachedWorktree").map((c) => c.path)).toEqual([a.worktree]);
    expect(e.dirs.has(left)).toBe(true);
  });
});

describe("TestSpawnRollsBackReusedCheckoutOnSaveFailure", () => {
  test("SpawnRollsBackReusedCheckoutOnSaveFailure", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const repoDir = abs("/ghq/github.com/kukv/aurora");
    const checkout = abs("/ws/alpha/tasks/fix-login/aurora");
    const updateErr = new Error("update failed");
    e.tasks.updateErr = updateErr;

    expect(await caught(e.svc.spawn(tk.id, "aurora", fixLogin, title, true))).toBe(updateErr);
    // チェックアウトは消さず、今のコミットのまま detached に戻してから、作ったブランチを消す
    expect(e.git.methods()).toEqual([...reuseCalls, "HeadCommit", "UndoSwitchCreate"]);
    const undo = first(e.git.called("UndoSwitchCreate"));
    expect(undo.path).toEqual(checkout);
    expect(undo.branch).toEqual(fixLogin);
    expect(e.git.hasBranch(repoDir, fixLogin)).toBe(false);
    expect(e.dirs.has(checkout)).toBe(true);
    expect(e.pub.events()).toEqual([]);

    // 元の形に戻ったので、やり直せば同じチェックアウトを使える
    e.tasks.updateErr = undefined;
    const a = await spawn(e, tk.id, "aurora");
    expect(a.worktree).toEqual(checkout);
    expect(a.branch).toEqual(fixLogin);
  });
});

describe("TestSpawnCleansUpNewWorktreeOnSaveFailure", () => {
  test("SpawnCleansUpNewWorktreeOnSaveFailure", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    const repoDir = abs("/ghq/github.com/kukv/aurora");
    const br2 = branch.newName("fix-login-2");
    const updateErr = new Error("update failed");
    e.tasks.updateErr = updateErr;

    expect(await caught(e.svc.spawn(tk.id, "aurora", fixLogin, title, true))).toBe(updateErr);
    // 新しく作った worktree とブランチだけを消す(使い回したチェックアウトには触れない)
    expect(e.git.methods()).toEqual([
      "BranchExists",
      "AddDetachedWorktree",
      "SwitchCreate",
      "RemoveWorktree",
      "DeleteBranchIfMerged",
    ]);
    const rm = at(e.git.calls, 3);
    expect(rm.path.toString()).toBe(path("/ws/alpha/tasks/fix-login/aurora-2"));
    expect(rm.repoDir).toEqual(repoDir);
    expect(rm.force).toBe(true);
    const del = at(e.git.calls, 4);
    expect(del.repoDir).toEqual(repoDir);
    expect(del.branch).toEqual(br2);
    expect(e.git.hasBranch(repoDir, br2)).toBe(false);
    expect(e.git.hasBranch(repoDir, fixLogin)).toBe(true);
    expect(e.dirs.has(abs("/ws/alpha/tasks/fix-login/aurora"))).toBe(true);
    expect(e.pub.events().length).toBe(1);

    // <タスク名>-2 の枠が空いたので、やり直せば同じ名前で作れる
    e.tasks.updateErr = undefined;
    const a = await spawn(e, tk.id, "aurora");
    expect(a.name.toString()).toBe("aurora-2");
    expect(a.branch).toEqual(br2);
  });
});

describe("TestSpawnCleansUpNewWorktreeOnSwitchFailure", () => {
  test("SpawnCleansUpNewWorktreeOnSwitchFailure", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    const boom = new Error("switch failed");
    e.git.errs.set("SwitchCreate", boom);

    expect(await caught(e.svc.spawn(tk.id, "aurora", fixLogin, title, true))).toBe(boom);
    // ブランチはできていないので、worktree だけを消す
    expect(e.git.methods()).toEqual(["BranchExists", "AddDetachedWorktree", "SwitchCreate", "RemoveWorktree"]);
    expect(at(e.git.calls, 3).path.toString()).toBe(path("/ws/alpha/tasks/fix-login/aurora-2"));
    expect((await e.tasks.find(tk.id)).agents.length).toBe(1);
  });
});

describe("TestSpawnReusedCheckoutSwitchFailureTouchesNothing", () => {
  test("SpawnReusedCheckoutSwitchFailureTouchesNothing", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const boom = new Error("switch failed");
    e.git.errs.set("SwitchCreate", boom);

    expect(await caught(e.svc.spawn(tk.id, "aurora", fixLogin, title, true))).toBe(boom);
    // 何も作れていないので、チェックアウトもブランチも触らない
    expect(e.git.methods()).toEqual(reuseCalls);
    expect(e.dirs.has(abs("/ws/alpha/tasks/fix-login/aurora"))).toBe(true);
  });
});

describe("TestCloseWaitsForInFlightSpawn", () => {
  test("CloseWaitsForInFlightSpawn", async () => {
    const e = newEnv();
    const tk = await leadTask(e);

    // spawn が worktree にブランチを作っている途中で close を呼ぶ。直列でなければ、増えたエージェントを Retire しないまま閉じる
    let switches = 0;
    let closed: Promise<unknown> | undefined;
    e.git.fail = async (c) => {
      if (c.method === "SwitchCreate" && ++switches === 1) {
        // 投げたものを値で受け、あとで確かめる(捕まえ損ねた rejection を残さない)
        closed = e.svc.close(tk.id).then(
          () => undefined,
          (err: unknown) => err,
        );
        // 直列なら close は待たされるので、ここで一度譲ってから続ける
        await yieldToOthers();
      }
      return undefined;
    };
    const a = await e.svc.spawn(tk.id, "aurora", fixLogin, title, true);
    expect(closed).toBeDefined();
    expect(await closed).toBeUndefined();
    const o = leadOf(tk);
    expect(e.stopper.retired).toEqual([o.id, a.id]);
    expect(e.timeline.deleted).toEqual([o.id, a.id]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestConcurrentSpawns", () => {
  test("ConcurrentSpawns", async () => {
    const e = newEnv();
    const tk = await leadTask(e);

    // 1 つ目が worktree にブランチを作っている途中で 2 つ目を呼ぶ。直列でなければ、2 つ目は同じチェックアウトを選ぶ
    let switches = 0;
    let second: Promise<unknown> | undefined;
    e.git.fail = async (c) => {
      if (c.method === "SwitchCreate" && ++switches === 1) {
        second = e.svc.spawn(tk.id, "aurora", fixLogin, title, true).then(
          () => undefined,
          (err: unknown) => err,
        );
        // 直列なら 2 つ目は待たされるので、ここで一度譲ってから続ける
        await yieldToOthers();
      }
      return undefined;
    };
    await e.svc.spawn(tk.id, "aurora", fixLogin, title, true);
    expect(second).toBeDefined();
    expect(await second).toBeUndefined();
    // 同じチェックアウトや同じ -2 を選び合わず、負けた側の後始末で勝った側の worktree を消さない
    const saved = await e.tasks.find(tk.id);
    expect(saved.agents.map((a) => a.name.toString())).toEqual(["aurora", "aurora-2"]);
    expect(e.git.called("RemoveWorktree")).toEqual([]);
    expect(e.pub.events().length).toBe(2);
  });
});

describe("TestSpawnDecidesBranch", () => {
  test("SpawnDecidesBranch", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const br = branch.newName("align-url");

    const a1 = await e.svc.spawn(tk.id, "aurora", br, title, true);
    expect(a1.branch).toEqual(br);
    expect(await taskBranch(e, tk.id)).toEqual(br);
    // 決まったあとは省いても同じ名前になる
    const a2 = await e.svc.spawn(tk.id, "stratus", undefined, title, true);
    expect(a2.branch).toEqual(br);
  });
});

describe("TestSpawnWithoutBranchTouchesNothing", () => {
  test("SpawnWithoutBranchTouchesNothing", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const switches = e.git.called("SwitchCreate").length;
    const adds = e.git.called("AddDetachedWorktree").length;

    expect(await caught(e.svc.spawn(tk.id, "aurora", undefined, title, true))).toBeInstanceOf(ValidationError);
    expect(e.git.called("SwitchCreate").length).toBe(switches);
    expect(e.git.called("AddDetachedWorktree").length).toBe(adds);
    const saved = await e.tasks.find(tk.id);
    expect(saved.branch).toBeUndefined();
    expect(saved.agents.length).toBe(0);
    expect(e.pub.events()).toEqual([]);
  });
});

describe("TestSpawnChecksEveryRepoWhenDeciding", () => {
  test("SpawnChecksEveryRepoWhenDeciding", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const br = branch.newName("align-url");
    e.git.branches.clear();
    e.git.addBranch(abs("/ghq/github.com/kukv/stratus"), br);

    const err = await caught(e.svc.spawn(tk.id, "aurora", br, title, true));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      "いまの状態ではできません: 同じ名前のブランチが " +
        path("/ghq/github.com/kukv/stratus") +
        " にすでにあります: align-url。別の名前で呼び直してください",
    );
    expect(e.git.called("SwitchCreate")).toEqual([]);
    expect(await taskBranch(e, tk.id)).toBeUndefined();
  });
});

describe("TestSpawnFailureLeavesBranchUndecided", () => {
  test("SpawnFailureLeavesBranchUndecided", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const updateErr = new Error("update failed");
    e.tasks.updateErr = updateErr;
    expect(await caught(e.svc.spawn(tk.id, "aurora", branch.newName("align-url"), title, true))).toBe(updateErr);
    expect(await taskBranch(e, tk.id)).toBeUndefined();

    e.tasks.updateErr = undefined;
    const br = branch.newName("other");
    const a = await e.svc.spawn(tk.id, "aurora", br, title, true);
    expect(a.branch).toEqual(br);
    expect(await taskBranch(e, tk.id)).toEqual(br);
  });
});

describe("TestSpawnSkipsTouchedCheckout", () => {
  const cases: { name: string; touch: (e: Env, tk: task.Task) => Promise<void>; reused: boolean }[] = [
    { name: "触っていなければ、チェックアウトを渡す", touch: async () => {}, reused: true },
    {
      name: "リードがブランチを切っていれば、新しい worktree を作る",
      touch: async (e, tk) => {
        await e.svc.cutLeadBranch(tk.id, agent.newName("aurora"), fixLogin);
      },
      reused: false,
    },
    {
      name: "未コミットの変更があれば、新しい worktree を作る",
      touch: async (e, tk) => {
        e.git.dirt.set(
          task.findCheckout(tk, "aurora").worktree.toString(),
          new task.Dirtiness({ uncommitted: ["README.md"] }),
        );
      },
      reused: false,
    },
    {
      name: "手元の origin/* で数えた未 push だけなら、origin の先端と同じなのでチェックアウトを渡す",
      touch: async (e, tk) => {
        e.git.dirt.set(
          task.findCheckout(tk, "aurora").worktree.toString(),
          new task.Dirtiness({ uncommitted: [], unpushed: 1 }),
        );
      },
      reused: true,
    },
  ];
  for (const tc of cases) {
    test(tc.name, async () => {
      const e = newEnv();
      const tk = await leadTask(e);
      await tc.touch(e, tk);
      e.git.calls = [];

      const a = await spawn(e, tk.id, "aurora");
      const c = task.findCheckout(tk, "aurora");
      expect(a.worktree.equals(c.worktree)).toBe(tc.reused);
      expect(a.name.toString()).toBe(tc.reused ? "aurora" : "aurora-2");
    });
  }
});

describe("TestSpawnStartsFromLatest", () => {
  const repoDir = abs("/ghq/github.com/kukv/aurora");
  const checkout = abs("/ws/alpha/tasks/fix-login/aurora");
  const moved = "2".repeat(40);

  test("base が進んでいれば、元の worktree をリードに残して、新しい worktree を作る", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    e.git.remoteCommits.set(repoDir.toString(), moved);

    const a = await spawn(e, tk.id, "aurora");
    expect(a.name.toString()).toBe("aurora-2");
    expect(a.branch?.toString()).toBe("fix-login-2");
    expect(await e.git.headCommit(a.worktree)).toBe(moved);
    expect(e.git.called("SwitchCreate").map((c) => c.path)).toEqual([a.worktree]);
    const saved = await e.tasks.find(tk.id);
    expect(task.leadCheckouts(saved).some((c) => c.worktree.equals(checkout))).toBe(true);

    expect((await spawn(e, tk.id, "aurora")).name.toString()).toBe("aurora-3");
  });

  test("origin に聞けなければ、何も作らずに投げる", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const offline = new Error("offline");
    e.git.errs.set("RemoteCommit", offline);

    expect(await caught(e.svc.spawn(tk.id, "aurora", fixLogin, title, true))).toBe(offline);
    expect(e.git.methods()).toEqual(["BranchExists", "BranchExists", "RemoteCommit"]);
    const saved = await e.tasks.find(tk.id);
    expect(saved.agents).toEqual([]);
    expect(saved.branch).toBeUndefined();
    expect(e.pub.events()).toEqual([]);
  });

  test("ブランチを切るあいだに HEAD が動いたら、ブランチを消して投げ、やり直せる", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    e.git.fail = (c) => {
      if (c.method === "SwitchCreate") e.git.headCommits.set(checkout.toString(), moved);
      return undefined;
    };

    const err = await caught(e.svc.spawn(tk.id, "aurora", fixLogin, title, true));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toContain("もう一度 ws_spawn してください");
    expect(e.git.hasBranch(repoDir, fixLogin)).toBe(false);
    expect((await e.tasks.find(tk.id)).agents).toEqual([]);
    expect(e.pub.events()).toEqual([]);

    // HEAD はもう先端と違うので、やり直すと新しい worktree になる
    e.git.fail = undefined;
    expect((await spawn(e, tk.id, "aurora")).name.toString()).toBe("aurora-2");
  });
});

describe("TestSpawnApprovalFollowsLeadSession", () => {
  test("リードのセッションが承認を求めるなら、作ったエージェントは承認待ち", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const a = await e.svc.spawn(tk.id, "aurora", fixLogin, title, true);
    expect(a.approval).toBe("pending");
    expect(first((await e.tasks.find(tk.id)).agents).approval).toBe("pending");
  });

  test("求めないなら、ワークスペースが求めていても作ったエージェントは承認済み", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const a = await e.svc.spawn(tk.id, "aurora", fixLogin, title, false);
    expect(a.approval).toBe("approved");
    expect(first((await e.tasks.find(tk.id)).agents).approval).toBe("approved");
  });

  test("求めるなら、ワークスペースが求めていなくても作ったエージェントは承認待ち", async () => {
    const e = newEnv();
    const ws = workspace.open(e.in.workspace, abs("/ws/alpha"), [], false);
    e.svc = new Service({ ...e.deps, workspaces: new tasktest.Workspaces([ws]) });
    const tk = await leadTask(e);
    const a = await e.svc.spawn(tk.id, "aurora", fixLogin, title, true);
    expect(a.approval).toBe("pending");
  });
});

// requireSpawnable は ws_spawn がリポを足す前に呼ぶ。spawn の中と同じ決まりで、先に分かる理由で断る。
describe("TestRequireSpawnable", () => {
  const br = branch.newName("align-url");
  const nimbusDir = "/r/a/nimbus";

  // spawnableEnv は aurora と stratus のタスク(エージェント 0 体)と、候補に nimbus がある Env を返す。
  async function spawnableEnv(): Promise<{ e: Env; tk: task.Task }> {
    const e = newEnv();
    const tk = await leadTask(e);
    e.git.branches.clear();
    e.repos.items = [repo.judge(abs(nimbusDir), true)];
    return { e, tk };
  }

  test("通るときは、ブランチを確かめるだけで何も作らない", async () => {
    const { e, tk } = await spawnableEnv();
    await e.svc.requireSpawnable(tk.id, "nimbus", br);
    expect(e.git.methods()).toEqual(["BranchExists", "BranchExists", "BranchExists"]);
    expect(e.git.calls.map((c) => c.repoDir)).toEqual([
      abs(auroraRepoDir),
      abs("/ghq/github.com/kukv/stratus"),
      abs(nimbusDir),
    ]);
    expect(await e.tasks.find(tk.id)).toEqual(tk);
    expect(e.pub.events()).toEqual([]);
  });

  test("ブランチ名が決まっていれば git に触れない", async () => {
    const { e, tk } = await spawnableEnv();
    await e.tasks.save(task.withBranch(tk, br));
    await e.svc.requireSpawnable(tk.id, "nimbus", undefined);
    expect(e.git.calls).toEqual([]);
  });

  test("ブランチ名が決まっておらず、渡していなければ ValidationError", async () => {
    const { e, tk } = await spawnableEnv();
    const err = await caught(e.svc.requireSpawnable(tk.id, "nimbus", undefined));
    expect(err).toBeInstanceOf(ValidationError);
    expect(messageOf(err)).toBe("入力が正しくありません: ブランチ名を決めて渡してください");
    expect(e.git.calls).toEqual([]);
  });

  test("タスクのリポに同じ名前のブランチがあれば ConflictError", async () => {
    const { e, tk } = await spawnableEnv();
    e.git.addBranch(abs("/ghq/github.com/kukv/stratus"), br);
    const err = await caught(e.svc.requireSpawnable(tk.id, "nimbus", br));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      "いまの状態ではできません: 同じ名前のブランチが " +
        path("/ghq/github.com/kukv/stratus") +
        " にすでにあります: align-url。別の名前で呼び直してください",
    );
  });

  test("これから足すリポに同じ名前のブランチがあれば ConflictError", async () => {
    const { e, tk } = await spawnableEnv();
    e.git.addBranch(abs(nimbusDir), br);
    const err = await caught(e.svc.requireSpawnable(tk.id, "nimbus", br));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      "いまの状態ではできません: 同じ名前のブランチが " +
        path(nimbusDir) +
        " にすでにあります: align-url。別の名前で呼び直してください",
    );
  });
});
