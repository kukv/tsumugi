import { describe, expect, test } from "bun:test";
import * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import * as repo from "../../domain/repo/repo";
import type * as task from "../../domain/task/task";
import {
  abs,
  at,
  caught,
  choices,
  createdTask,
  legacySolo,
  type Env,
  fixLogin,
  messageOf,
  newEnv,
  path,
  spawn,
} from "./helpers.test";
import { FetchFailedError } from "./service";

const taskDir = "/ws/alpha/tasks/fix-login";
const nimbus = "/r/a/nimbus";

// addEnv は /r/a/aurora と /r/a/stratus を選んで作ったタスクと、候補に nimbus がある Env を返す。
async function addEnv(): Promise<{ e: Env; tk: task.Task }> {
  const e = newEnv();
  e.in = { ...e.in, repos: choices("/r/a/aurora", "/r/a/stratus") };
  const tk = await createdTask(e);
  e.repos.items = [repo.judge(abs(nimbus), true)];
  return { e, tk };
}

// requireUntouched は fetch も保存も発行もしていないことを確かめる。
async function requireUntouched(e: Env, tk: task.Task): Promise<void> {
  expect(e.git.called("Fetch")).toEqual([]);
  expect(e.git.called("AddDetachedWorktree")).toEqual([]);
  expect((await e.tasks.find(tk.id)).checkouts.length).toBe(tk.checkouts.length);
  expect(e.pub.events()).toEqual([]);
}

describe("TestAddByName", () => {
  test("候補の名前で足す", async () => {
    const { e, tk } = await addEnv();

    const got = await e.svc.add(tk.id, "nimbus", branch.zeroName);
    expect(got.added).toBe(true);
    expect(got.checkout.name.toString()).toBe("nimbus");
    expect(got.checkout.worktree).toEqual(abs(`${taskDir}/nimbus`));
    expect(e.git.methods()).toEqual(["Fetch", "DefaultBranch", "AddDetachedWorktree"]);
    const add = at(e.git.called("AddDetachedWorktree"), 0);
    expect(add.repoDir).toEqual(abs(nimbus));
    expect(add.path).toEqual(abs(`${taskDir}/nimbus`));
    expect(add.branch.toString()).toBe("main");
    const saved = await e.tasks.find(tk.id);
    expect(saved.checkouts.map((c) => c.name.toString())).toEqual(["aurora", "stratus", "nimbus"]);
    expect(e.pub.events()).toEqual([{ type: "TaskChanged", task: tk.id }]);
  });
});

describe("TestAddExisting", () => {
  const cases = [
    { name: "ExistingByName", ref: "aurora" },
    // 名前は大文字と小文字を区別しない
    { name: "ExistingByNameCase", ref: "AURORA" },
    { name: "ExistingByPath", ref: path("/R/A/AURORA/") },
  ];
  for (const tc of cases) {
    test(tc.name, async () => {
      const { e, tk } = await addEnv();

      const got = await e.svc.add(tk.id, tc.ref, branch.zeroName);
      expect(got.added).toBe(false);
      expect(got.checkout).toEqual(at(tk.checkouts, 0));
      expect(e.repos.calls).toBe(0);
      await requireUntouched(e, tk);
    });
  }
});

describe("TestAddExistingUnderOtherName", () => {
  test("名前で指したリポが別名で入っている", async () => {
    const e = newEnv();
    e.in = { ...e.in, repos: choices("/r/a/aurora", "/r/b/aurora") };
    const tk = await createdTask(e);
    e.repos.items = [repo.judge(abs("/r/a/aurora"), true)];

    // 名前 aurora のチェックアウトは無いので、候補から引いて fetch したあと、パスで今あるものと分かる
    const got = await e.svc.add(tk.id, "aurora", branch.zeroName);
    expect(got.added).toBe(false);
    expect(got.checkout.name.toString()).toBe("a-aurora");
    expect(got.checkout).toEqual(at(tk.checkouts, 0));
    expect(e.git.called("AddDetachedWorktree")).toEqual([]);
    expect((await e.tasks.find(tk.id)).checkouts.length).toBe(2);
    expect(e.pub.events()).toEqual([]);
  });
});

describe("TestAddNameClash", () => {
  test("今あるチェックアウトと名前がぶつかる", async () => {
    const { e, tk } = await addEnv();

    const got = await e.svc.add(tk.id, path("/r/b/aurora"), branch.zeroName);
    expect(got.added).toBe(true);
    expect(got.checkout.name.toString()).toBe("b-aurora");
    expect(got.checkout.worktree).toEqual(abs(`${taskDir}/b-aurora`));
  });
});

describe("TestAddBranchTaken", () => {
  test("タスクのブランチ名が足すリポにある", async () => {
    const { e, tk } = await addEnv();
    await spawn(e, tk.id, "aurora");
    e.git.calls = [];
    const published = e.pub.events().length;
    e.git.addBranch(abs(nimbus), fixLogin);

    const err = await caught(e.svc.add(tk.id, "nimbus", branch.zeroName));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      `いまの状態ではできません: 同じ名前のブランチが ${path(nimbus)} にすでにあります: fix-login`,
    );
    expect(e.git.called("AddDetachedWorktree")).toEqual([]);
    expect(e.pub.events().length).toBe(published);
  });
});

describe("TestAddDirTaken", () => {
  test("置き場所のディレクトリがある", async () => {
    const { e, tk } = await addEnv();
    e.dirs.add(abs(`${taskDir}/nimbus`));

    const err = await caught(e.svc.add(tk.id, "nimbus", branch.zeroName));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      `いまの状態ではできません: 同じ名前のディレクトリがタスクの中にすでにあります: ${path(`${taskDir}/nimbus`)}`,
    );
    expect(e.git.called("AddDetachedWorktree")).toEqual([]);
    // 利用者のディレクトリは消さない
    expect(e.dirs.has(abs(`${taskDir}/nimbus`))).toBe(true);
  });
});

describe("TestAddWorktreeFails", () => {
  test("worktree を作れない", async () => {
    const { e, tk } = await addEnv();
    const boom = new Error("boom");
    e.git.errs.set("AddDetachedWorktree", boom);

    await expect(e.svc.add(tk.id, "nimbus", branch.zeroName)).rejects.toBe(boom);
    expect(e.dirs.removed).toEqual([abs(`${taskDir}/nimbus`)]);
    expect((await e.tasks.find(tk.id)).checkouts.length).toBe(2);
    expect(e.pub.events()).toEqual([]);
  });
});

describe("TestAddSaveFails", () => {
  test("保存できない", async () => {
    const { e, tk } = await addEnv();
    const boom = new Error("boom");
    e.tasks.updateErr = boom;

    await expect(e.svc.add(tk.id, "nimbus", branch.zeroName)).rejects.toBe(boom);
    const rm = at(e.git.called("RemoveWorktree"), 0);
    expect(rm.repoDir).toEqual(abs(nimbus));
    expect(rm.path).toEqual(abs(`${taskDir}/nimbus`));
    expect(e.dirs.has(abs(`${taskDir}/nimbus`))).toBe(false);
    expect(e.pub.events()).toEqual([]);
  });
});

describe("TestAddSolo", () => {
  test("ソロのタスク", async () => {
    const e = newEnv();
    const tk = await legacySolo(e);
    e.repos.items = [repo.judge(abs(nimbus), true)];

    const err = await caught(e.svc.add(tk.id, "nimbus", branch.zeroName));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe("いまの状態ではできません: ソロのタスクにはリポジトリを追加できません");
    expect(e.repos.calls).toBe(0);
    await requireUntouched(e, tk);
  });
});

describe("TestAddFetchFails", () => {
  test("fetch に失敗する", async () => {
    const { e, tk } = await addEnv();
    e.git.errs.set("Fetch", new Error("offline"));

    const err = await caught(e.svc.add(tk.id, "nimbus", branch.zeroName));
    expect(err).toBeInstanceOf(FetchFailedError);
    expect(e.git.called("AddDetachedWorktree")).toEqual([]);
    expect(e.pub.events()).toEqual([]);
  });
});

describe("TestAddNeedBase", () => {
  test("デフォルトブランチが分からない", async () => {
    const { e, tk } = await addEnv();
    e.git.defaultName = branch.zeroName;
    e.git.remote = [branch.newName("main"), branch.newName("develop")];

    const err = await caught(e.svc.add(tk.id, "nimbus", branch.zeroName));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      `いまの状態ではできません: ${path(nimbus)} のデフォルトブランチが分かりません。候補: main, develop。base に選んだものを渡して呼び直してください`,
    );
    expect(e.git.called("AddDetachedWorktree")).toEqual([]);
  });

  test("リモートにブランチが無い", async () => {
    const { e, tk } = await addEnv();
    e.git.defaultName = branch.zeroName;
    e.git.remote = [];

    const err = await caught(e.svc.add(tk.id, "nimbus", branch.zeroName));
    expect(err).toBeInstanceOf(ConflictError);
    expect(messageOf(err)).toBe(
      `いまの状態ではできません: ${path(nimbus)} のリモートにブランチがありません。空のリポジトリなら、最初のコミットを push してから追加してください`,
    );
    expect(e.git.called("AddDetachedWorktree")).toEqual([]);
  });

  test("base を渡せば足せる", async () => {
    const { e, tk } = await addEnv();
    e.git.defaultName = branch.zeroName;

    const got = await e.svc.add(tk.id, "nimbus", branch.newName("develop"));
    expect(got.checkout.base.toString()).toBe("develop");
    expect(at(e.git.called("AddDetachedWorktree"), 0).branch.toString()).toBe("develop");
  });
});
