import { describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import type { Spawner } from "../orchestration/service";
import {
  abs,
  at,
  branchedTask,
  caught,
  choices,
  createdTask,
  type Env,
  first,
  messageOf,
  newEnv,
  leadTask,
  leadOf,
  path,
  paths,
  soloRepoDir,
  soloWorktree,
  spawn,
  legacySolo,
  unbranchedAgent,
} from "./helpers.test";
import { FetchFailedError, NeedBaseError, Service } from "./service";

// T5 の orchestration が使う入口の形を確かめる。
describe("Spawner", () => {
  test("task.Service は orchestration の Spawner の形を満たす", () => {
    const s: Spawner = newEnv().svc;
    expect(s).toBeInstanceOf(Service);
  });
});

describe("TestCreateOneRepo", () => {
  test("CreateOneRepo", async () => {
    const e = newEnv();
    e.in = { ...e.in, name: task.newName("ログインを直す") };
    const got = await e.svc.create(e.in);
    // ブランチは変更するときに切るので、作るときは調べも切りもしない
    expect(e.git.methods()).toEqual(["Fetch", "DefaultBranch", "AddDetachedWorktree"]);
    // リポが 1 つでもリードを置き、エージェントはまだいない
    expect(got.hasLead()).toBe(true);
    expect(e.tasks.items).toEqual([got]);
    expect(got.name).toEqual(e.in.name);
    expect(got.dir).toEqual(abs("/ws/alpha/tasks/ログインを直す"));
    expect(got.agents).toEqual([]);
    expect(leadOf(got).worktree).toEqual(got.dir);
    expect(got.checkouts.length).toBe(1);
    const c = first(got.checkouts);
    expect(c.name.toString()).toBe("tsumugi");
    expect(c.base.toString()).toBe("main");
    expect(c.repoDir.toString()).toBe(path("/ghq/github.com/kukv/tsumugi"));
    expect(c.worktree).toEqual(got.dir.join("tsumugi"));
  });
});

describe("TestMigrateSolo", () => {
  test("ソロのタスクだけをリード付きに移す", async () => {
    const e = newEnv();
    const solo = await legacySolo(e);
    e.in = { ...e.in, name: task.newName("ほか") };
    const led = await createdTask(e);

    const got = await e.svc.migrateSolo();
    expect(got.failed).toEqual([]);
    expect(got.migrated.length).toBe(1);
    const m = first(got.migrated);
    expect(m.id).toEqual(solo.id);
    expect(m.hasLead()).toBe(true);
    expect(agent.isLead(leadOf(m).role)).toBe(true);
    expect(leadOf(m).worktree).toEqual(solo.dir);
    // 元のエージェントはリードにならず、そのまま agents に残る。チェックアウトはその worktree だけ
    expect(m.agents).toEqual(solo.agents);
    expect(m.checkouts.map((c) => c.worktree)).toEqual([abs(soloWorktree)]);
    // 保存して発行する。リード付きのタスクは変えない
    expect(await e.tasks.find(solo.id)).toEqual(m);
    expect(await e.tasks.find(led.id)).toEqual(led);
    expect(e.pub.events()).toEqual([{ type: "TaskChanged", task: solo.id }]);
    // worktree には触れない
    expect(e.git.methods()).toEqual([]);

    // 2 回目は移すものが無い
    expect(await e.svc.migrateSolo()).toEqual({ migrated: [], failed: [] });
  });

  test("ソロが無ければ空", async () => {
    const e = newEnv();
    await createdTask(e);
    expect(await e.svc.migrateSolo()).toEqual({ migrated: [], failed: [] });
    expect(e.pub.events()).toEqual([]);
  });

  test("保存に失敗したタスクは failed に入れ、ほかのタスクは続けて移す", async () => {
    const e = newEnv();
    const s1 = await legacySolo(e);
    const s2 = s1.with({ id: task.newID(), name: task.newName("ほか") });
    const s3 = s1.with({ id: task.newID(), name: task.newName("みっつめ") });
    await e.tasks.save(s2);
    await e.tasks.save(s3);
    const boom = new Error("書けません");
    const update = e.tasks.update.bind(e.tasks);
    e.tasks.update = async (id, fn) => {
      if (id.equals(s2.id)) throw boom;
      return update(id, fn);
    };

    const got = await e.svc.migrateSolo();
    expect(got.migrated.map((t) => t.id)).toEqual([s1.id, s3.id]);
    expect(got.failed).toEqual([{ id: s2.id, error: boom }]);
    // 失敗したタスクはソロのまま(次の起動でもう一度試す)で、発行しない
    expect((await e.tasks.find(s2.id)).isSolo()).toBe(true);
    expect(e.pub.events()).toEqual([
      { type: "TaskChanged", task: s1.id },
      { type: "TaskChanged", task: s3.id },
    ]);
  });

  test("取り消されたら、そのまま投げる", async () => {
    const e = newEnv();
    await legacySolo(e);
    const ac = new AbortController();
    const reason = new Error("取り消し");
    e.tasks.update = async () => {
      ac.abort(reason);
      throw new Error("止まった");
    };
    await expect(e.svc.migrateSolo(ac.signal)).rejects.toBe(reason);
  });
});

describe("TestCreateWithLead", () => {
  test("CreateWithLead", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: choices("/ghq/github.com/kukv/aurora", "/ghq/github.com/kukv/stratus") };

    const got = await e.svc.create(e.in);
    // 全リポで fetch → base を確かめてから worktree を作る。ブランチはエージェントを増やすときに作る
    expect(e.git.methods()).toEqual([
      "Fetch",
      "Fetch",
      "DefaultBranch",
      "DefaultBranch",
      "AddDetachedWorktree",
      "AddDetachedWorktree",
    ]);
    expect(got.hasLead()).toBe(true);
    expect(got.checkouts.length).toBe(2);
    expect(got.agents.length).toBe(0);
    const o = leadOf(got);
    expect(agent.isLead(o.role)).toBe(true);
    expect(o.worktree).toEqual(got.dir);
    expect(got.dir.toString()).toBe(path("/ws/alpha/tasks/fix-login"));
    expect(e.tasks.items.length).toBe(1);
    expect(first(e.tasks.items).id).toEqual(got.id);
    const adds = e.git.called("AddDetachedWorktree");
    const wantDirs = [abs("/ws/alpha/tasks/fix-login/aurora"), abs("/ws/alpha/tasks/fix-login/stratus")];
    expect(paths(adds)).toEqual(wantDirs);
    expect(at(adds, 1).repoDir.toString()).toBe(path("/ghq/github.com/kukv/stratus"));
    expect(at(adds, 1).branch.toString()).toBe("main");
    const c = at(got.checkouts, 1);
    expect(c.name.toString()).toBe("stratus");
    expect(c.worktree).toEqual(at(wantDirs, 1));
    expect(c.base.toString()).toBe("main");
  });
});

describe("TestCreateNoRepos", () => {
  test("CreateNoRepos", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: [] };
    const got = await e.svc.create(e.in);
    expect(got.hasLead()).toBe(true);
    expect(got.checkouts).toEqual([]);
    expect(got.agents).toEqual([]);
    expect(leadOf(got).worktree).toEqual(abs("/ws/alpha/tasks/fix-login"));
    expect(e.git.methods()).toEqual([]);
    // リードの作業場所なので、worktree が無くてもディレクトリは作る
    expect(e.dirs.has(got.dir)).toBe(true);
    expect(e.tasks.items).toEqual([got]);
  });
});

describe("TestCloseNoRepos", () => {
  test("CloseNoRepos", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: [] };
    const tk = await createdTask(e);

    await e.svc.close(tk.id);
    expect(e.git.methods()).toEqual([]);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCreateFetchFailureListsRepos", () => {
  test("CreateFetchFailureListsRepos", async () => {
    const e = newEnv();
    e.in = {
      ...e.in,
      repos: choices("/ghq/github.com/kukv/aurora", "/ghq/github.com/kukv/stratus", "/ghq/github.com/kukv/tsumugi"),
    };
    const failing = [abs("/ghq/github.com/kukv/aurora"), abs("/ghq/github.com/kukv/tsumugi")];
    e.git.fail = (c) => {
      if (c.method === "Fetch" && failing.some((f) => f.equals(c.repoDir))) return new Error("network");
      return undefined;
    };

    const err = await caught(e.svc.create(e.in));
    expect(err).toBeInstanceOf(FetchFailedError);
    expect(err).toBeInstanceOf(ConflictError);
    const ff = err as FetchFailedError;
    expect(ff.repos).toEqual([at(e.in.repos, 0).repo, at(e.in.repos, 2).repo]);
    expect(ff.causes.length).toBe(2);
    // 理由が分かるよう、リポごとに git の失敗の文を添える
    expect(ff.message).toBe(
      "次のリポジトリを取得できませんでした: " +
        path("/ghq/github.com/kukv/aurora") +
        "（network）, " +
        path("/ghq/github.com/kukv/tsumugi") +
        "（network）",
    );
    // 失敗したリポを全部集めてから返し、何も作らない
    expect(e.git.methods()).toEqual(["Fetch", "Fetch", "Fetch"]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCreateFetchCancelled", () => {
  test("CreateFetchCancelled", async () => {
    const e = newEnv();
    const ac = new AbortController();
    ac.abort();
    e.git.errs.set("Fetch", ac.signal.reason);

    const err = await caught(e.svc.create(e.in, ac.signal));
    // 取り消しは利用者に見せる失敗ではないので、そのまま返す
    expect(err).toBe(ac.signal.reason);
    expect(err).not.toBeInstanceOf(FetchFailedError);
    expect(err).not.toBeInstanceOf(ConflictError);
  });
});

describe("TestCreateNeedBaseNamesRepo", () => {
  test("CreateNeedBaseNamesRepo", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: choices("/ghq/github.com/kukv/aurora", "/ghq/github.com/kukv/stratus") };
    e.git.remote = [branch.newName("develop")];
    e.git.fail = (c) => {
      if (c.method === "DefaultBranch" && c.repoDir.toString() === path("/ghq/github.com/kukv/stratus")) {
        return new NotFoundError("default branch");
      }
      return undefined;
    };

    const err = await caught(e.svc.create(e.in));
    expect(err).toBeInstanceOf(NeedBaseError);
    expect(err).toBeInstanceOf(ConflictError);
    const nb = err as NeedBaseError;
    expect(nb.repo).toEqual(at(e.in.repos, 1).repo);
    expect(nb.candidates).toEqual(e.git.remote);
    expect(nb.message).toContain(path("/ghq/github.com/kukv/stratus"));
    expect(e.git.methods()).not.toContain("AddDetachedWorktree");
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCreateCleansUpOnSecondWorktreeFailure", () => {
  test("CreateCleansUpOnSecondWorktreeFailure", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: choices("/ghq/github.com/kukv/aurora", "/ghq/github.com/kukv/stratus") };
    const boom = new Error("worktree add failed");
    e.git.fail = (c) => {
      if (c.method === "AddDetachedWorktree" && c.repoDir.toString() === path("/ghq/github.com/kukv/stratus")) {
        return boom;
      }
      return undefined;
    };

    expect(await caught(e.svc.create(e.in))).toBe(boom);
    // 作れた 1 つ目だけを、その本体から消す
    const rm = e.git.called("RemoveWorktree");
    expect(rm.length).toBe(1);
    expect(first(rm).path.toString()).toBe(path("/ws/alpha/tasks/fix-login/aurora"));
    expect(first(rm).repoDir.toString()).toBe(path("/ghq/github.com/kukv/aurora"));
    expect(first(rm).force).toBe(true);
    expect(e.dirs.removed.map((d) => d.toString())).toEqual([path("/ws/alpha/tasks/fix-login")]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCreateWithLeadSaveFailure", () => {
  test("CreateWithLeadSaveFailure", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: choices("/ghq/github.com/kukv/aurora", "/ghq/github.com/kukv/stratus") };
    const boom = new Error("save failed");
    e.tasks.saveErr = boom;

    expect(await caught(e.svc.create(e.in))).toBe(boom);
    expect(e.git.called("RemoveWorktree").length).toBe(2);
    expect(e.dirs.removed.map((d) => d.toString())).toEqual([path("/ws/alpha/tasks/fix-login")]);
  });
});

describe("TestCreateNameWithSlash", () => {
  test("CreateNameWithSlash", async () => {
    const e = newEnv();
    e.in = { ...e.in, name: task.newName("feature/login") };
    const got = await e.svc.create(e.in);
    expect(got.dir.toString()).toBe(path("/ws/alpha/tasks/feature-login"));
    expect(got.name.toString()).toBe("feature/login");
    expect(first(got.checkouts).worktree.toString()).toBe(path("/ws/alpha/tasks/feature-login/tsumugi"));
  });
});

// タスク名はブランチ名と別なので、同じ名前のブランチがあっても作れる。
describe("TestCreateIgnoresSameNamedBranch", () => {
  const cases: [string, string[]][] = [
    ["リポ 1 つ", ["/ghq/github.com/kukv/tsumugi"]],
    ["リポ 2 つ", ["/ghq/github.com/kukv/tsumugi", "/ghq/github.com/kukv/stratus"]],
  ];
  for (const [name, repos] of cases) {
    test(name, async () => {
      const e = newEnv();
      e.in = { ...e.in, repos: choices(...repos) };
      e.git.addBranch(abs(soloRepoDir), branch.newName("fix-login"));
      const got = await e.svc.create(e.in);
      expect(got.branch.isZero()).toBe(true);
      expect(e.tasks.items.length).toBe(1);
    });
  }
});

describe("TestCreateNeedBase", () => {
  test("CreateNeedBase", async () => {
    const e = newEnv();
    e.git.defaultName = branch.zeroName;
    e.git.remote = [branch.newName("develop"), branch.newName("trunk")];

    const err = await caught(e.svc.create(e.in));
    expect(err).toBeInstanceOf(NeedBaseError);
    expect(err).toBeInstanceOf(ConflictError);
    const nb = err as NeedBaseError;
    expect(nb.candidates).toEqual(e.git.remote);
    expect(nb.repo).toEqual(first(e.in.repos).repo);
    expect(nb.message).toBe(`${path(soloRepoDir)} のデフォルトブランチを選んでください`);
    // base を選ぶ前に保存しない
    expect(e.tasks.items).toEqual([]);

    e.in = { ...e.in, repos: [{ repo: first(e.in.repos).repo, base: first(e.git.remote) }] };
    await e.svc.create(e.in);
    expect(first(first(e.tasks.items).checkouts).base).toEqual(first(e.in.repos).base);
  });
});

describe("TestCloseBlocked", () => {
  test("CloseBlocked", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    e.git.dirt.set(first(tk.agents).worktree.toString(), new task.Dirtiness({ uncommitted: [" M a.go"] }));

    const err = await caught(e.svc.close(tk.id));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      "いまの状態ではできません: 未コミットか未 push の変更がある worktree が 1 個あります（最初: tsumugi）",
    );
    expect(e.stopper.retired).toEqual([]);
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.tasks.items.length).toBe(1);
  });
});

describe("TestCloseClean", () => {
  test("CloseClean", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);

    await e.svc.close(tk.id);
    // 止めたあとにもう一度確かめてから消す
    expect(e.git.methods()).toEqual(["Dirtiness", "Dirtiness", "RemoveWorktree", "DeleteBranchIfMerged"]);
    // 閉じられると確かめたあとなので、サブモジュールがあっても消せるよう force で消す
    expect(at(e.git.calls, 2).force).toBe(true);
    const ids = tk.members().map((m) => m.id);
    // 閉じる途中に届いたメッセージでプロセスを起こさないよう、Stop でなく Retire で止める
    expect(e.stopper.retired).toEqual(ids);
    expect(e.stopper.stopped).toEqual([]);
    expect(e.stopper.reinstated).toEqual([]);
    expect(e.timeline.deleted).toEqual(ids);
    expect(e.outbox.deleted).toEqual(ids);
    expect(e.contexts.deleted).toEqual(ids);
    expect(e.attachments.deleted).toEqual(ids);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseWithoutBranch", () => {
  test("CloseWithoutBranch", async () => {
    const e = newEnv();
    const tk = await unbranchedAgent(e);
    const wt = first(tk.agents).worktree.toString();

    // ブランチが無くても、未コミットか未 push があれば何も消さずに止める
    const cases: [string, task.Dirtiness][] = [
      ["未コミット", new task.Dirtiness({ uncommitted: [" M a.go"] })],
      ["未 push", new task.Dirtiness({ unpushed: 1 })],
    ];
    for (const [, dirt] of cases) {
      e.git.dirt.set(wt, dirt);
      expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
      expect(e.git.methods()).not.toContain("RemoveWorktree");
      expect(e.stopper.retired).toEqual([]);
      expect(e.dirs.removed).toEqual([]);
      expect(e.tasks.items.length).toBe(1);
    }

    e.git.dirt.delete(wt);
    e.git.calls = [];
    await e.svc.close(tk.id);
    // 消すブランチが無いので DeleteBranchIfMerged を呼ばない
    expect(e.git.methods()).toEqual(["Dirtiness", "Dirtiness", "RemoveWorktree"]);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

// 本体がどこにあっても、選んだリポの絶対パスがそのまま fetch とチェックアウトに使われる。
describe("TestCreateFetchesRepoDir", () => {
  test("CreateFetchesRepoDir", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: choices("/src/api") };
    const got = await e.svc.create(e.in);
    const f = e.git.called("Fetch");
    expect(f.length).toBe(1);
    expect(first(f).repoDir).toEqual(abs("/src/api"));
    expect(got.checkouts.length).toBe(1);
    expect(first(got.checkouts).repoDir).toEqual(abs("/src/api"));
  });
});

describe("TestCloseAfterWorktreeRemoved", () => {
  test("CloseAfterWorktreeRemoved", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    // 利用者が worktree のディレクトリを手で消した
    e.dirs.drop(first(tk.agents).worktree);

    await e.svc.checkClose(tk.id);
    e.git.calls = [];
    await e.svc.close(tk.id);
    expect(e.git.methods()).toEqual(["BranchDirtiness", "BranchDirtiness", "PruneWorktrees", "DeleteBranchIfMerged"]);
    expect(e.tasks.items).toEqual([]);
    expect(e.timeline.deleted).toEqual(tk.members().map((m) => m.id));
  });
});

describe("TestCloseWithoutBranchAfterWorktreeRemoved", () => {
  test("CloseWithoutBranchAfterWorktreeRemoved", async () => {
    const e = newEnv();
    const tk = await unbranchedAgent(e);
    // ブランチを切る前に、利用者が worktree のディレクトリを手で消した
    e.dirs.drop(first(tk.agents).worktree);

    expect(await e.svc.checkClose(tk.id)).toEqual([]);
    e.git.calls = [];
    await e.svc.close(tk.id);
    // 数えるブランチも消すブランチも無いので、登録だけ prune で消す
    expect(e.git.methods()).toEqual(["PruneWorktrees"]);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseAfterWorktreeRemovedKeepsUnpushed", () => {
  test("CloseAfterWorktreeRemovedKeepsUnpushed", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    e.dirs.drop(first(tk.agents).worktree);
    e.git.branchDirt.set(tk.branch.toString(), new task.Dirtiness({ unpushed: 2 }));

    const blockers = await e.svc.checkClose(tk.id);
    expect(blockers.length).toBe(1);
    expect(first(blockers).dirtiness.unpushed).toBe(2);
    e.git.calls = [];
    expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
    expect(e.git.methods()).not.toContain("PruneWorktrees");
    expect(e.git.methods()).not.toContain("DeleteBranchIfMerged");
    expect(e.tasks.items.length).toBe(1);
  });
});

describe("TestCloseRetryAfterPartialFailure", () => {
  test("CloseRetryAfterPartialFailure", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const boom = new Error("remove failed");
    e.dirs.err = boom; // worktree を消したあと、タスクのディレクトリを消すところで失敗する

    const err = await caught(e.svc.close(tk.id));
    // 引退させたまま途中で止まったので、もう一度閉じるよう利用者に伝える(画面に理由が出るよう ConflictError で包む)
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).cause).toBe(boom);
    expect(messageOf(err)).toBe(
      "いまの状態ではできません: 途中で停止しました。もう一度削除してください: remove failed",
    );
    // worktree だけ消えてタスクは残る
    expect(e.dirs.has(first(tk.agents).worktree)).toBe(false);
    expect(e.tasks.items.length).toBe(1);

    e.dirs.err = undefined;
    e.git.calls = [];
    await e.svc.close(tk.id);
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCreateTaskDirExists", () => {
  test("CreateTaskDirExists", async () => {
    const e = newEnv();
    e.dirs.add(abs("/ws/alpha/tasks/fix-login"));

    const err = await caught(e.svc.create(e.in));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      `いまの状態ではできません: 同じ名前のタスクのディレクトリがすでにあります: ${path("/ws/alpha/tasks/fix-login")}`,
    );
    // 利用者のディレクトリなので消さない
    expect(e.dirs.removed).toEqual([]);
    expect(e.git.methods()).not.toContain("AddDetachedWorktree");
  });
});

describe("TestCreateAddWorktreeFailure", () => {
  test("CreateAddWorktreeFailure", async () => {
    const e = newEnv();
    const boom = new Error("worktree add failed");
    e.git.errs.set("AddDetachedWorktree", boom);

    expect(await caught(e.svc.create(e.in))).toBe(boom);
    // 作れていない worktree を消そうとしない
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.dirs.removed.map((d) => d.toString())).toEqual([path("/ws/alpha/tasks/fix-login")]);
  });
});

describe("TestCreateSaveFailure", () => {
  test("CreateSaveFailure", async () => {
    const e = newEnv();
    const boom = new Error("save failed");
    e.tasks.saveErr = boom;

    expect(await caught(e.svc.create(e.in))).toBe(boom);
    // ブランチは作っていないので、worktree だけを消す
    const last = at(e.git.calls, e.git.calls.length - 1);
    expect(last.method).toBe("RemoveWorktree");
    expect(last.path).toEqual(abs(soloWorktree));
    expect(last.force).toBe(true);
    expect(e.git.methods()).not.toContain("DeleteBranchIfMerged");
    expect(e.dirs.removed.map((d) => d.toString())).toEqual([path("/ws/alpha/tasks/fix-login")]);

    // 同じ名前でやり直せる
    e.tasks.saveErr = undefined;
    await e.svc.create(e.in);
  });
});

describe("TestCloseDirtiedWhileStopping", () => {
  test("CloseDirtiedWhileStopping", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    // 止まる直前にエージェントがファイルを書いた
    e.stopper.onStop = () => {
      e.git.dirt.set(first(tk.agents).worktree.toString(), new task.Dirtiness({ uncommitted: ["?? late.txt"] }));
    };

    expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
    // 書いたばかりのファイルごと消さない
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.dirs.removed).toEqual([]);
    expect(e.tasks.items.length).toBe(1);
    // 閉じるのをやめたので、また送れるよう戻す
    expect(e.stopper.reinstated).toEqual(tk.members().map((m) => m.id));
  });
});

describe("TestCloseRetiresBeforeStopping", () => {
  test("CloseRetiresBeforeStopping", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const a = await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    const members = [leadOf(tk).id, a.id];
    // 止まる直前にエージェントがファイルを書いた
    e.stopper.onStop = () => {
      e.git.dirt.set(a.worktree.toString(), new task.Dirtiness({ uncommitted: ["?? late.txt"] }));
    };

    expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
    // リードも含めて全員を Retire し、閉じるのをやめたので全員を戻す
    expect(e.stopper.retired).toEqual(members);
    expect(e.stopper.reinstated).toEqual(members);
    expect(e.stopper.stopped).toEqual([]);
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.dirs.removed).toEqual([]);
    expect(e.tasks.items.length).toBe(1);
  });
});

describe("TestCloseWithLead", () => {
  test("CloseWithLead", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const a = await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    const members = [leadOf(tk).id, a.id];

    await e.svc.close(tk.id);
    // 調べて消すのはエージェントの worktree と、使っていないチェックアウト(stratus)
    expect(e.git.methods()).toEqual([
      "Dirtiness",
      "Dirtiness",
      "Dirtiness",
      "Dirtiness",
      "RemoveWorktree",
      "RemoveWorktree",
      "DeleteBranchIfMerged",
    ]);
    const rm = e.git.called("RemoveWorktree");
    expect(paths(rm)).toEqual([a.worktree, abs("/ws/alpha/tasks/fix-login/stratus")]);
    expect(at(rm, 1).repoDir.toString()).toBe(path("/ghq/github.com/kukv/stratus"));
    expect(at(rm, 1).force).toBe(true);
    // ブランチを消すのはエージェントの分だけ
    const del = first(e.git.called("DeleteBranchIfMerged"));
    expect(del.repoDir).toEqual(a.repoDir);
    expect(del.branch).toEqual(a.branch);
    expect(e.stopper.retired).toEqual(members);
    expect(e.stopper.reinstated).toEqual([]);
    expect(e.timeline.deleted).toEqual(members);
    expect(e.outbox.deleted).toEqual(members);
    expect(e.contexts.deleted).toEqual(members);
    expect(e.attachments.deleted).toEqual(members);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseWithLeadIdleCheckoutRemoved", () => {
  test("CloseWithLeadIdleCheckoutRemoved", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    // 誰も使っていないチェックアウトのディレクトリを利用者が手で消した
    e.dirs.drop(abs("/ws/alpha/tasks/fix-login/stratus"));

    await e.svc.close(tk.id);
    // detached なのでブランチのコミットを数えず、登録だけ prune で消す
    expect(e.git.methods()).toEqual(["Dirtiness", "Dirtiness", "RemoveWorktree", "PruneWorktrees"]);
    expect(first(e.git.called("PruneWorktrees")).repoDir.toString()).toBe(path("/ghq/github.com/kukv/stratus"));
    expect(e.tasks.items).toEqual([]);
  });
});

// stratus(誰も使っていないチェックアウト)でリードがブランチ fix-login を切ったあとのタスクを返す。
async function leadBranchedTask(e: Env): Promise<task.Task> {
  let tk = await leadTask(e);
  const c = tk.findCheckout("stratus");
  const fixLogin = branch.newName("fix-login");
  await e.git.switchCreate(c.worktree, fixLogin);
  tk = tk.giveCheckoutBranch(c.name, fixLogin);
  await e.tasks.save(tk);
  e.git.calls = [];
  return tk;
}

describe("TestCloseLeadBranchUnpushed", () => {
  test("CloseLeadBranchUnpushed", async () => {
    const e = newEnv();
    const tk = await leadBranchedTask(e);
    const c = tk.findCheckout("stratus");
    e.dirs.drop(c.worktree);
    e.git.branchDirt.set("fix-login", new task.Dirtiness({ unpushed: 2 }));

    const blockers = await e.svc.checkClose(tk.id);
    expect(blockers.map((b) => [b.name, b.dirtiness.unpushed])).toEqual([[c.name, 2]]);
  });
});

describe("TestCloseLeadBranchDeletes", () => {
  test("CloseLeadBranchDeletes", async () => {
    const e = newEnv();
    const tk = await leadBranchedTask(e);
    const c = tk.findCheckout("stratus");

    await e.svc.close(tk.id);
    const del = e.git.called("DeleteBranchIfMerged");
    expect(del.map((d) => [d.repoDir, d.branch])).toEqual([[c.repoDir, c.branch]]);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestCloseRetireFailureReinstatesAll", () => {
  test("CloseRetireFailureReinstatesAll", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const a = await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    const boom = new Error("stop failed");
    e.stopper.retireErrs.set(a.id.toString(), boom);
    const members = [leadOf(tk).id, a.id];

    expect(await caught(e.svc.close(tk.id))).toBe(boom);
    // 止められなかったので閉じるのをやめ、先に Retire したリードも含めて全員を戻す
    expect(e.stopper.retired).toEqual(members);
    expect(e.stopper.reinstated).toEqual(members);
    // 止めたあとの確認にも進まない
    expect(e.git.methods()).toEqual(["Dirtiness", "Dirtiness"]);
    expect(e.dirs.removed).toEqual([]);
    expect(e.tasks.items.length).toBe(1);
  });
});

// pendingAgent は、ワークスペースが承認を求めるタスクに aurora を作った(承認待ちの)ときのタスクとエージェントと、
// そこまでに出たイベントの数を返す。
async function pendingAgent(e: Env): Promise<{ tk: task.Task; a: agent.Agent; published: number }> {
  const tk = await leadTask(e);
  const a = await spawn(e, tk.id, "aurora");
  return { tk, a, published: e.pub.events().length };
}

describe("TestApprovePersists", () => {
  test("通すと保存して TaskChanged を 1 回出し、true を返す", async () => {
    const e = newEnv();
    const { tk, a, published } = await pendingAgent(e);
    expect(await e.svc.approve(tk.id, a.name)).toBe(true);
    const saved = await e.tasks.find(tk.id);
    expect(saved.agents.map((x) => x.approval)).toEqual([agent.approvalApproved]);
    expect(e.pub.events().slice(published)).toEqual([{ type: "TaskChanged", task: tk.id }]);
  });

  test("もう承認済みなら保存も発行もせず false", async () => {
    const e = newEnv();
    const { tk, a } = await pendingAgent(e);
    await e.svc.approve(tk.id, a.name);
    const published = e.pub.events().length;
    const update = spyOn(e.tasks, "update");
    expect(await e.svc.approve(tk.id, a.name)).toBe(false);
    expect(update).not.toHaveBeenCalled();
    expect(e.pub.events().length).toBe(published);
  });
});

describe("TestApproveLead", () => {
  test("リードの名前は ConflictError で、保存しない", async () => {
    const e = newEnv();
    const { tk, published } = await pendingAgent(e);
    const update = spyOn(e.tasks, "update");
    await expect(e.svc.approve(tk.id, agent.leadName())).rejects.toBeInstanceOf(ConflictError);
    expect(update).not.toHaveBeenCalled();
    expect(e.pub.events().length).toBe(published);
  });
});

describe("TestApproveUnknown", () => {
  test("居ない名前は NotFoundError で、保存しない", async () => {
    const e = newEnv();
    const { tk, published } = await pendingAgent(e);
    const update = spyOn(e.tasks, "update");
    await expect(e.svc.approve(tk.id, agent.newName("stratus"))).rejects.toBeInstanceOf(NotFoundError);
    expect(update).not.toHaveBeenCalled();
    expect(e.pub.events().length).toBe(published);
  });
});

describe("TestApprovePendingIn", () => {
  test("承認を求めないワークスペースの承認待ちのエージェントを承認済みにして保存し、タスクごとに TaskChanged を出す", async () => {
    const e = newEnv();
    const { tk, published } = await pendingAgent(e);
    const other = (await e.tasks.find(tk.id)).with({ id: task.newID(), workspace: workspace.newName("other") });
    await e.tasks.save(other);
    const ws = await e.deps.workspaces.find(tk.workspace);
    await e.svc.approvePendingIn(workspace.withSpecReview(ws, false));
    const saved = await e.tasks.find(tk.id);
    expect(saved.agents.map((x) => x.approval)).toEqual([agent.approvalApproved]);
    expect(saved.lead).toEqual(tk.lead);
    expect((await e.tasks.find(other.id)).agents.map((x) => x.approval)).toEqual([agent.approvalPending]);
    expect(e.pub.events().slice(published)).toEqual([{ type: "TaskChanged", task: tk.id }]);
  });

  test("承認を求めるワークスペースなら保存も発行もしない", async () => {
    const e = newEnv();
    const { tk, published } = await pendingAgent(e);
    const update = spyOn(e.tasks, "update");
    await e.svc.approvePendingIn(await e.deps.workspaces.find(tk.workspace));
    expect(update).not.toHaveBeenCalled();
    expect(e.pub.events().length).toBe(published);
  });
});

describe("TestArchive", () => {
  test("変更が残っていても、何も消さずに全員を止めてアーカイブにする", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    e.git.dirt.set(first(tk.agents).worktree.toString(), new task.Dirtiness({ uncommitted: [" M a.go"], unpushed: 2 }));
    e.git.calls = [];

    await e.svc.archive(tk.id);
    expect((await e.tasks.find(tk.id)).archived).toBe(true);
    expect(e.stopper.retired).toEqual(tk.members().map((m) => m.id));
    expect(e.stopper.reinstated).toEqual([]);
    expect(e.git.calls).toEqual([]);
    expect(e.dirs.removed).toEqual([]);
    expect(e.timeline.deleted).toEqual([]);
    expect(e.pub.events().at(-1)).toEqual({ type: "TaskChanged", task: tk.id });
  });

  test("停止か保存に失敗したら、アーカイブにせず全員を戻す", async () => {
    const boom = new Error("boom");
    const cases: ((e: Env, tk: task.Task) => void)[] = [
      (e, tk) => e.stopper.retireErrs.set(first(tk.agents).id.toString(), boom),
      (e) => {
        e.tasks.updateErr = boom;
      },
    ];
    for (const breakIt of cases) {
      const e = newEnv();
      const tk = await branchedTask(e);
      breakIt(e, tk);
      expect(await caught(e.svc.archive(tk.id))).toBe(boom);
      expect((await e.tasks.find(tk.id)).archived).toBe(false);
      expect(e.stopper.reinstated).toEqual(tk.members().map((m) => m.id));
    }
  });

  test("戻すと、また送れるようにして保存する", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    await e.svc.archive(tk.id);

    await e.svc.restore(tk.id);
    expect(await e.tasks.find(tk.id)).toEqual(tk);
    expect(e.stopper.reinstated).toEqual(tk.members().map((m) => m.id));
    expect(e.pub.events().at(-1)).toEqual({ type: "TaskChanged", task: tk.id });
  });

  test("アーカイブしたまま閉じられる", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    await e.svc.archive(tk.id);
    await e.svc.close(tk.id);
    expect(e.tasks.items).toEqual([]);
  });
});

describe("TestDiscard", () => {
  test("変更が残っていても、ローカルブランチごと消す", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const a = first(tk.agents);
    e.git.dirt.set(a.worktree.toString(), new task.Dirtiness({ uncommitted: [" M a.go"], unpushed: 2 }));

    await e.svc.discard(tk.id);
    // 変更の有無は調べない
    expect(e.git.methods()).toEqual(["RemoveWorktree", "DeleteBranch"]);
    expect(at(e.git.calls, 0).force).toBe(true);
    expect(e.git.hasBranch(a.repoDir, a.branch)).toBe(false);
    const ids = tk.members().map((m) => m.id);
    expect(e.stopper.retired).toEqual(ids);
    expect(e.timeline.deleted).toEqual(ids);
    expect(e.attachments.deleted).toEqual(ids);
    expect(e.dirs.removed).toEqual([tk.dir]);
    expect(e.tasks.items).toEqual([]);
  });

  test("元のブランチと同じ名前のブランチは消さない", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    await e.tasks.save(tk.with({ agents: tk.agents.map((a) => a.with({ base: a.branch })) }));

    await e.svc.discard(tk.id);
    expect(e.git.methods()).toEqual(["RemoveWorktree"]);
  });

  test("止められなければ、何も消さずに全員を戻す", async () => {
    const e = newEnv();
    const tk = await branchedTask(e);
    const boom = new Error("stop failed");
    e.stopper.retireErrs.set(first(tk.agents).id.toString(), boom);

    expect(await caught(e.svc.discard(tk.id))).toBe(boom);
    expect(e.git.calls).toEqual([]);
    expect(e.stopper.reinstated).toEqual(tk.members().map((m) => m.id));
    expect(e.tasks.items.length).toBe(1);
  });
});
