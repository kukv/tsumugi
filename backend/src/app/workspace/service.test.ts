import { describe, expect, test } from "bun:test";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as repo from "../../domain/repo/repo";
import * as settings from "../../domain/settings/settings";
import * as task from "../../domain/task/task";
import * as dws from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import { Service } from "./service";
import * as workspacetest from "./workspacetest/fake";

const mustAbs = fspathtest.abs;
const mustName = dws.newName;

const locations = settings.newLocations([mustAbs("/repos/a"), mustAbs("/repos/b")], mustAbs("/ws"));

// ready は置き場所が整った設定を返す。
function ready(): workspacetest.Settings {
  return new workspacetest.Settings({ value: new settings.Settings({ locations }) });
}

test("グループの作成・名前の変更・解除を保存し、所属するタスクを残す", async () => {
  const w = dws.open(mustName("work"), mustAbs("/ws/work"), []);
  const r = new workspacetest.Repository({ items: [w] });
  const ts = new workspacetest.Tasks();
  const svc = new Service({
    repo: r,
    dirs: new workspacetest.Dirs(),
    repos: new workspacetest.RepoScanner(),
    st: ready(),
    ts,
  });
  const group = await svc.createGroup(w.name, dws.newGroupTitle("Login"));
  expect((await r.find(w.name)).groups).toEqual([group]);
  const t = new task.Task({
    id: task.newID(),
    workspace: w.name,
    name: task.newName("ログインを直す"),
    dir: mustAbs("/ws/work/tasks/login"),
    mode: "solo",
    group: group.id,
  });
  ts.items = [t];

  const title = dws.newGroupTitle("認証");
  await svc.renameGroup(w.name, group.id, title);
  expect((await r.find(w.name)).groups).toEqual([{ ...group, title }]);
  await svc.removeGroup(w.name, group.id);
  expect((await r.find(w.name)).groups).toEqual([]);
  expect(await ts.list()).toEqual([t]);
});

describe("TestImportOnce", () => {
  test("ImportOnce", async () => {
    const found = dws.open(mustName("alpha"), mustAbs("/ws/alpha"), []);
    const r = new workspacetest.Repository();
    const dirs = new workspacetest.Dirs({ found: [found] });
    const st = ready();
    const svc = new Service({
      repo: r,
      dirs,
      repos: new workspacetest.RepoScanner(),
      st,
      ts: new workspacetest.Tasks(),
    });

    await svc.importOnce();
    expect(r.items.length).toBe(1);
    expect(r.items[0]?.name).toEqual(found.name);
    expect(r.importedFlag).toBe(true);
    expect(dirs.scanRoots[0]).toEqual(locations.workspaceRoot);
    expect(dirs.scanRepos[0]).toEqual(locations.repoRoots);

    await svc.importOnce();
    expect(dirs.scanCalls).toBe(1);
  });
});

describe("TestImportOnceWaitsForSettings", () => {
  test("ImportOnceWaitsForSettings", async () => {
    const found = dws.open(mustName("alpha"), mustAbs("/ws/alpha"), []);
    const r = new workspacetest.Repository();
    const dirs = new workspacetest.Dirs({ found: [found] });
    const st = new workspacetest.Settings();
    const svc = new Service({
      repo: r,
      dirs,
      repos: new workspacetest.RepoScanner(),
      st,
      ts: new workspacetest.Tasks(),
    });

    await svc.importOnce();
    // 整う前
    expect(dirs.scanCalls).toBe(0);
    expect(r.importedFlag).toBe(false);
    expect(r.items).toEqual([]);

    st.value = ready().value;
    await svc.importOnce();
    // 整ったあと
    expect(dirs.scanCalls).toBe(1);
    expect(r.importedFlag).toBe(true);
    expect(r.items.length).toBe(1);
  });
});

describe("TestCreateUsesWorkspaceRoot", () => {
  test("CreateUsesWorkspaceRoot", async () => {
    const r = new workspacetest.Repository();
    const dirs = new workspacetest.Dirs();
    const st = new workspacetest.Settings();
    const svc = new Service({
      repo: r,
      dirs,
      repos: new workspacetest.RepoScanner(),
      st,
      ts: new workspacetest.Tasks(),
    });

    // 整う前は置き場所が決まっていないことの ConflictError
    const err = await svc.create(mustName("alpha")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toBe(
      "いまの状態ではできません: 先にリポジトリとワークスペースの置き場所を決めてください",
    );
    expect(dirs.createCalls).toEqual([]);
    expect(r.items).toEqual([]);

    st.value = ready().value;
    const w = await svc.create(mustName("alpha"));
    expect(dirs.createRoots).toEqual([locations.workspaceRoot]);
    expect(w.dir).toEqual(mustAbs("/ws/alpha"));
    expect(r.items.length).toBe(1);
  });
});

describe("TestReposPassesRootsAndSkip", () => {
  test("ReposPassesRootsAndSkip", async () => {
    const p = repo.newPath(fspathtest.path("/repos/a/tsumugi"));
    const want = [new repo.Candidate({ dir: p.dir(), path: p, problem: "" })];
    const rs = new workspacetest.RepoScanner({ candidates: want });
    const st = new workspacetest.Settings();
    const svc = new Service({
      repo: new workspacetest.Repository(),
      dirs: new workspacetest.Dirs(),
      repos: rs,
      st,
      ts: new workspacetest.Tasks(),
    });

    // 整う前は空で、探さない
    expect(await svc.repos()).toEqual([]);
    expect(rs.calls).toBe(0);

    st.value = ready().value;
    expect(await svc.repos()).toEqual(want);
    expect(rs.roots).toEqual(locations.repoRoots);
    expect(rs.skip).toEqual(locations.workspaceRoot);
  });
});

describe("TestSettingsLoadErrorIsReturned", () => {
  test("SettingsLoadErrorIsReturned", async () => {
    const boom = new Error("boom");
    const st = new workspacetest.Settings({ err: boom });
    const svc = new Service({
      repo: new workspacetest.Repository(),
      dirs: new workspacetest.Dirs(),
      repos: new workspacetest.RepoScanner(),
      st,
      ts: new workspacetest.Tasks(),
    });
    await expect(svc.importOnce()).rejects.toBe(boom);
    await expect(svc.create(mustName("alpha"))).rejects.toBe(boom);
    await expect(svc.repos()).rejects.toBe(boom);
  });
});

describe("TestCreateWorkspaceConflict", () => {
  test("CreateWorkspaceConflict", async () => {
    const conflict = new ConflictError("exists");
    const r = new workspacetest.Repository();
    const dirs = new workspacetest.Dirs({ createErr: conflict });
    const svc = new Service({
      repo: r,
      dirs,
      repos: new workspacetest.RepoScanner(),
      st: ready(),
      ts: new workspacetest.Tasks(),
    });

    // Dirs のエラーをそのまま返す
    await expect(svc.create(mustName("alpha"))).rejects.toBe(conflict);
    expect(r.items).toEqual([]);
  });
});

describe("TestCreateRefusesTakenName", () => {
  test("名前を変えたワークスペースの元の名前では、ディレクトリを作らずに断る", async () => {
    const { svc, r, dirs, w } = closeFixture(true);
    await svc.rename(w.name, dws.newTitle("自宅"));
    await expect(svc.create(w.name)).rejects.toBeInstanceOf(ConflictError);
    expect(dirs.createCalls).toEqual([]);
    expect(r.items).toEqual([{ ...w, title: dws.newTitle("自宅") }]);
  });
});

// closeFixture は ws を 1 つだけ持つ Service とフェイクを返す。
function closeFixture(onlyLinks: boolean, ...tasks: task.Task[]) {
  const w = dws.open(mustName("alpha"), mustAbs("/ws/alpha"), []);
  const r = new workspacetest.Repository({ items: [w] });
  const dirs = new workspacetest.Dirs({ onlyLinks });
  const ts = new workspacetest.Tasks({ items: tasks });
  const svc = new Service({
    repo: r,
    dirs,
    repos: new workspacetest.RepoScanner(),
    st: ready(),
    ts,
  });
  return { svc, r, dirs, ts, w };
}

describe("TestCloseRemovesRecordAndDir", () => {
  test("CloseRemovesRecordAndDir", async () => {
    const { svc, r, dirs, w } = closeFixture(true);
    expect(await svc.close(w.name, true)).toBe(false);
    expect(r.items).toEqual([]);
    expect(dirs.removedDirs).toEqual([w.dir]);
  });
});

describe("TestCloseKeepsDirWithOtherFiles", () => {
  test("CloseKeepsDirWithOtherFiles", async () => {
    const { svc, r, dirs, w } = closeFixture(false);
    expect(await svc.close(w.name, true)).toBe(true);
    expect(r.items).toEqual([]);
    expect(dirs.removedDirs).toEqual([]);
  });
});

describe("TestCloseWithoutRemovingDir", () => {
  test("CloseWithoutRemovingDir", async () => {
    const { svc, r, dirs, w } = closeFixture(true);
    expect(await svc.close(w.name, false)).toBe(false);
    expect(dirs.removeCalls).toBe(0);
    expect(r.items).toEqual([]);
  });
});

describe("TestCloseRefusesWhenTasksRemain", () => {
  test("CloseRefusesWhenTasksRemain", async () => {
    const w = dws.open(mustName("alpha"), mustAbs("/ws/alpha"), []);
    // Task は ID・名前・置き場所・モードを省けないので埋める
    const tk = new task.Task({
      id: task.newID(),
      workspace: w.name,
      name: task.newName("fix-login"),
      dir: mustAbs("/ws/alpha/tasks/fix-login"),
      mode: "solo",
    });
    const { svc, r, dirs } = closeFixture(true, tk);
    await expect(svc.close(w.name, true)).rejects.toBeInstanceOf(ConflictError);
    expect(r.items.length).toBe(1);
    expect(dirs.removeCalls).toBe(0);
  });
});

describe("読めない記録", () => {
  test("読めないタスクが残っていれば、記録もディレクトリも消さずに断る", async () => {
    const { svc, r, dirs, ts, w } = closeFixture(true);
    ts.broken = [{ workspace: "alpha", name: "fix-login", title: undefined, dir: undefined, reason: "x" }];
    await expect(svc.close(w.name, true)).rejects.toThrow("タスクが残っています: 読み込めないタスク『fix-login』");
    expect(r.items.length).toBe(1);
    expect(dirs.removeCalls).toBe(0);
  });

  test("読めないワークスペースと同じ名前では作らず、取り込みもしない", async () => {
    const { svc, r, dirs, w } = closeFixture(true);
    r.items = [];
    r.broken = [{ name: "alpha", title: undefined, reason: "x" }];
    dirs.found = [w];
    await expect(svc.create(w.name)).rejects.toBeInstanceOf(ConflictError);
    expect(dirs.createCalls).toEqual([]);
    await svc.importOnce();
    expect(r.items).toEqual([]);
  });
});

describe("TestCloseKeepsRecordWhenDirRemovalFails", () => {
  test("CloseKeepsRecordWhenDirRemovalFails", async () => {
    const { svc, r, dirs, w } = closeFixture(true);
    dirs.removeErr = new Error("boom");
    await expect(svc.close(w.name, true)).rejects.toBe(dirs.removeErr);
    expect(r.items.length).toBe(1);
  });
});

describe("TestCloseUnknownWorkspace", () => {
  test("CloseUnknownWorkspace", async () => {
    const { svc } = closeFixture(true);
    await expect(svc.close(mustName("nope"), true)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("TestSavePolicy", () => {
  test("ファイルが無ければ雛形を返し、保存するまで書かない", async () => {
    const { svc, dirs, w } = closeFixture(true);
    const got = await svc.policy(w.name);
    expect(got).toEqual({ text: dws.policy.strictTemplate, exists: false });
    expect(dirs.policies.size).toBe(0);

    expect(await svc.savePolicy(w.name, "# 新しい方針\n", got.text)).toEqual({
      saved: true,
      current: { text: "# 新しい方針\n", exists: true },
    });
    expect(await svc.policy(w.name)).toEqual({ text: "# 新しい方針\n", exists: true });
  });

  test("編集のあいだに変更されていれば、書かずに今の方針を返す", async () => {
    const { svc, dirs, w } = closeFixture(true);
    const p = w.dir.join(dws.policy.fileName).toString();
    dirs.policies.set(p, "ほかの変更");
    expect(await svc.savePolicy(w.name, "自分の編集", "元の方針")).toEqual({
      saved: false,
      current: { text: "ほかの変更", exists: true },
    });
    expect(dirs.policies.get(p)).toBe("ほかの変更");
  });

  test("居ない名前は NotFoundError", async () => {
    const { svc } = closeFixture(true);
    await expect(svc.policy(mustName("nope"))).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.savePolicy(mustName("nope"), "a", "b")).rejects.toBeInstanceOf(NotFoundError);
  });
});
