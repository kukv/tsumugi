import { describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import { FetchFailedError, NeedBaseError } from "./errors";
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
} from "./helpers.test";

test("指定したグループでタスクを作り、移動すると保存後に通知する", async () => {
  const e = newEnv();
  const ws = await e.deps.workspaces.find(e.in.workspace);
  const group = { id: workspace.newGroupID(), title: workspace.newGroupTitle("Login") };
  spyOn(e.deps.workspaces, "find").mockResolvedValue(workspace.addGroup(ws, group));
  const t = await e.svc.create({ ...e.in, group: group.id });
  expect((await e.tasks.find(t.id)).group).toEqual(group.id);

  e.pub.clear();
  const publish = spyOn(e.pub, "publish");
  const saved = e.pub.waitFor((event) => event.type === "TaskChanged" && event.task.equals(t.id), 1000);
  await e.svc.move(t.id, undefined);
  expect(await saved).toEqual({ type: "TaskChanged", task: t.id });
  expect(publish).toHaveBeenCalledTimes(1);
  expect(await e.tasks.find(t.id)).toEqual(t.with({ group: undefined }));

  const boom = new Error("保存できません");
  e.tasks.updateErr = boom;
  await expect(e.svc.move(t.id, group.id)).rejects.toBe(boom);
  expect(publish).toHaveBeenCalledTimes(1);
});

test("タスクのワークスペースに無いグループへは移動できず、保存も通知もしない", async () => {
  const e = newEnv();
  const t = await createdTask(e);
  const id = workspace.newGroupID();
  const update = spyOn(e.tasks, "update");
  const moving = e.svc.move(t.id, id);
  await expect(moving).rejects.toBeInstanceOf(NotFoundError);
  await expect(moving).rejects.toThrow(`見つかりません: グループ ${id.toString()}`);
  expect(update).not.toHaveBeenCalled();
  expect(e.pub.events()).toEqual([]);
});

test("グループが存在しない場合は worktree を作る前に断る", async () => {
  const e = newEnv();
  const id = workspace.newGroupID();
  const creating = e.svc.create({ ...e.in, group: id });
  await expect(creating).rejects.toBeInstanceOf(NotFoundError);
  await expect(creating).rejects.toThrow(`見つかりません: グループ ${id.toString()}`);
  expect(e.git.methods()).toEqual([]);
  expect(e.tasks.items).toEqual([]);
  expect(e.pub.events()).toEqual([]);
});

describe("TestCreateOneRepo", () => {
  test("CreateOneRepo", async () => {
    const e = newEnv();
    e.in = { ...e.in, name: task.newName("ログインを直す") };
    const got = await e.svc.create(e.in);
    // ブランチは変更するときに切るので、作るときは調べも切りもしない
    expect(e.git.methods()).toEqual(["Fetch", "DefaultBranch", "AddDetachedWorktree"]);
    // リポが 1 つでもリードを置き、エージェントはまだいない
    expect(got.mode).toBe("lead");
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
    expect(m.mode).toBe("lead");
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
    expect((await e.tasks.find(s2.id)).mode).toBe("solo");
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
    expect(got.mode).toBe("lead");
    expect(got.checkouts.length).toBe(2);
    expect(got.agents.length).toBe(0);
    const o = leadOf(got);
    expect(o.worktree).toEqual(got.dir);
    expect(got.dir.toString()).toBe(path("/ws/alpha/tasks/fix-login"));
    expect(e.tasks.items.length).toBe(1);
    expect(first(e.tasks.items).id).toEqual(got.id);
    const adds = e.git.called("AddDetachedWorktree");
    const wantDirs = [abs("/ws/alpha/tasks/fix-login/aurora"), abs("/ws/alpha/tasks/fix-login/stratus")];
    expect(paths(adds)).toEqual(wantDirs);
    expect(at(adds, 1).repoDir.toString()).toBe(path("/ghq/github.com/kukv/stratus"));
    expect(at(adds, 1).branch?.toString()).toBe("main");
    const c = at(got.checkouts, 1);
    expect(c.name.toString()).toBe("stratus");
    expect(c.worktree).toEqual(at(wantDirs, 1));
    expect(c.base.toString()).toBe("main");
  });
});

describe("作ったことの知らせ", () => {
  test("保存すると TaskListChanged を 1 回出す", async () => {
    const e = newEnv();
    await e.svc.create(e.in);
    expect(e.pub.events()).toEqual([{ type: "TaskListChanged" }]);
  });
});

describe("TestCreateNoRepos", () => {
  test("CreateNoRepos", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: [] };
    const got = await e.svc.create(e.in);
    expect(got.mode).toBe("lead");
    expect(got.checkouts).toEqual([]);
    expect(got.agents).toEqual([]);
    expect(leadOf(got).worktree).toEqual(abs("/ws/alpha/tasks/fix-login"));
    expect(e.git.methods()).toEqual([]);
    // リードの作業場所なので、worktree が無くてもディレクトリは作る
    expect(e.dirs.has(got.dir)).toBe(true);
    expect(e.tasks.items).toEqual([got]);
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

describe("TestCreateNeedBase", () => {
  test("CreateNeedBase", async () => {
    const e = newEnv();
    e.git.defaultName = undefined;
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

    const base = first(e.git.remote);
    e.in = { ...e.in, repos: [{ repo: first(e.in.repos).repo, base }] };
    await e.svc.create(e.in);
    expect(first(first(e.tasks.items).checkouts).base).toEqual(base);
  });
});

describe("削除が途中で止まったタスクが残っているとき", () => {
  const named = (e: Env, name: string) => ({ ...e.in, name: task.newName(name) });

  // stopped は、point で失敗してディレクトリだけが消えたタスク fix-login を残す
  async function stopped(e: Env, point: "会話" | "ブランチ"): Promise<task.Task> {
    const tk = await branchedTask(e);
    e.dirs.add(tk.dir);
    const boom = new Error("boom");
    if (point === "会話") spyOn(e.timeline, "delete").mockRejectedValueOnce(boom);
    else spyOn(e.git, "deleteBranchIfMerged").mockRejectedValueOnce(boom);
    expect(await caught(e.svc.close(tk.id))).toBeInstanceOf(ConflictError);
    expect(e.dirs.has(tk.dir)).toBe(false);
    e.git.calls = [];
    return tk;
  }

  test.each(["会話", "ブランチ"] as const)(
    "%sで止まったら、同じ名前では何も作らずに断り、消し終えれば作れる",
    async (point) => {
      const e = newEnv();
      const tk = await stopped(e, point);
      const removed = [...e.dirs.removed];
      const present = [...e.dirs.present];

      const err = await caught(e.svc.create(e.in));
      expect(err).toBeInstanceOf(ConflictError);
      expect(messageOf(err)).toBe(
        `いまの状態ではできません: 同じ名前のタスクのディレクトリがすでにあります: ${path("/ws/alpha/tasks/fix-login")}`,
      );
      expect(e.git.methods()).not.toContain("AddDetachedWorktree");
      expect(e.dirs.removed).toEqual(removed);
      expect([...e.dirs.present]).toEqual(present);
      expect(e.tasks.items.map((t) => t.id)).toEqual([tk.id]);

      await e.svc.close(tk.id);
      const again = await e.svc.create(e.in);
      expect(e.tasks.items).toEqual([again]);
    },
  );

  // 違う名前でも、OS が同じディレクトリとみなすもの
  test.each(["Fix-Login", "fix login"])("%s でも断る", async (name) => {
    const e = newEnv();
    await stopped(e, "会話");
    expect(await caught(e.svc.create(named(e, name)))).toBeInstanceOf(ConflictError);
    expect(e.git.methods()).not.toContain("AddDetachedWorktree");
    expect(e.tasks.items.length).toBe(1);
  });

  test("別の名前と、別のワークスペースの同じ名前は作れる", async () => {
    const e = newEnv();
    await stopped(e, "会話");
    const beta = workspace.open(workspace.newName("beta"), abs("/ws/beta"), []);
    spyOn(e.deps.workspaces, "find").mockResolvedValueOnce(beta);
    expect((await e.svc.create({ ...e.in, workspace: beta.name })).dir).toEqual(abs("/ws/beta/tasks/fix-login"));
    await e.svc.create(named(e, "fix-login-2"));
    expect(e.tasks.items.length).toBe(3);
  });
});

describe("壊れて一覧に出ないタスクが残っているとき", () => {
  const broken = (over: Partial<task.Unreadable>): task.Unreadable => ({
    workspace: "alpha",
    name: "fix-login",
    title: undefined,
    dir: path("/ws/alpha/tasks/fix-login"),
    reason: "x",
    ...over,
  });

  test.each([
    ["記録のパス", { name: undefined }],
    ["大文字と小文字だけが違う記録のパス", { name: undefined, dir: path("/ws/alpha/tasks/Fix-Login") }],
    ["名前から割り出したパス", { dir: "x" }],
  ])("%sと同じ場所には、ディレクトリが無くても、何も作らずに断る", async (_, over) => {
    const e = newEnv();
    e.tasks.broken = [broken(over)];
    const err = await caught(e.svc.create(e.in));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      `いまの状態ではできません: 同じ名前のタスクのディレクトリがすでにあります: ${path("/ws/alpha/tasks/fix-login")}`,
    );
    expect(e.git.methods()).not.toContain("AddDetachedWorktree");
    expect(e.tasks.items).toEqual([]);
  });

  test("別の場所のものと、場所の分からないものがあっても作れる", async () => {
    const e = newEnv();
    e.tasks.broken = [
      broken({ name: "other", dir: path("/ws/alpha/tasks/other") }),
      broken({ name: undefined, dir: undefined }),
    ];
    const t = await e.svc.create(e.in);
    expect(e.tasks.items).toEqual([t]);
  });
});

test("大文字と小文字を区別する場所では、大文字と小文字だけが違う名前のタスクを並べて作れる", async () => {
  const e = newEnv();
  e.in = { ...e.in, repos: [] };
  await e.svc.create(e.in);
  await e.svc.create({ ...e.in, name: task.newName("Fix-Login") });
  expect(e.tasks.items.length).toBe(2);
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
    expect(saved.agents.map((x) => x.approval)).toEqual(["approved"]);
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

describe("TestApprovePendingIn", () => {
  test("承認を求めないワークスペースの承認待ちのエージェントを承認済みにして保存し、タスクごとに TaskChanged を出す", async () => {
    const e = newEnv();
    const { tk, published } = await pendingAgent(e);
    const other = (await e.tasks.find(tk.id)).with({ id: task.newID(), workspace: workspace.newName("other") });
    await e.tasks.save(other);
    const ws = await e.deps.workspaces.find(tk.workspace);
    await e.svc.approvePendingIn(workspace.withSpecReview(ws, false));
    const saved = await e.tasks.find(tk.id);
    expect(saved.agents.map((x) => x.approval)).toEqual(["approved"]);
    expect(saved.lead).toEqual(tk.lead);
    expect((await e.tasks.find(other.id)).agents.map((x) => x.approval)).toEqual(["pending"]);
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

describe("setSpecReview", () => {
  test("要らないにすると承認待ちのエージェントを承認済みにし、要るにしても戻さない", async () => {
    const e = newEnv();
    const { tk } = await pendingAgent(e);
    const approvals = async () => (await e.tasks.find(tk.id)).agents.map((a) => a.approval);
    await e.svc.setSpecReview(tk.workspace, true);
    expect(await approvals()).toEqual(["pending"]);
    await e.svc.setSpecReview(tk.workspace, false);
    expect(await approvals()).toEqual(["approved"]);
    await e.svc.setSpecReview(tk.workspace, true);
    expect(await approvals()).toEqual(["approved"]);
  });

  test("承認済みにするのに失敗したら、切り替えたまま、そのエラーを投げる", async () => {
    const e = newEnv();
    const { tk } = await pendingAgent(e);
    const boom = new Error("boom");
    e.tasks.updateErr = boom;
    const set = spyOn(e.deps.specReviews, "setSpecReview");
    expect(await caught(e.svc.setSpecReview(tk.workspace, false))).toBe(boom);
    // 元に戻す呼び出しをしない
    expect(set.mock.calls.map(([, on]) => on)).toEqual([false]);
  });
});

describe("createAndSend", () => {
  test("作ってから、最初の指示をリードに送る", async () => {
    const e = newEnv();
    const tk = await e.svc.createAndSend(e.in, "直して");
    expect(e.tasks.items).toEqual([tk]);
    expect(e.sender.sent).toEqual([{ id: leadOf(tk).id, text: "直して" }]);
  });

  test("最初の指示が空なら送らない", async () => {
    const e = newEnv();
    await e.svc.createAndSend(e.in, "");
    expect(e.sender.sent).toEqual([]);
  });

  test("作れなければ送らない", async () => {
    const e = newEnv();
    const boom = new Error("boom");
    e.tasks.saveErr = boom;
    expect(await caught(e.svc.createAndSend(e.in, "直して"))).toBe(boom);
    expect(e.sender.sent).toEqual([]);
  });

  test("送れなければ、タスクを片づけずに、そのエラーを投げる", async () => {
    const e = newEnv();
    const boom = new Error("boom");
    e.sender.err = boom;
    expect(await caught(e.svc.createAndSend(e.in, "直して"))).toBe(boom);
    expect(e.tasks.items.length).toBe(1);
    expect(e.git.methods()).not.toContain("RemoveWorktree");
    expect(e.dirs.removed).toEqual([]);
  });
});
