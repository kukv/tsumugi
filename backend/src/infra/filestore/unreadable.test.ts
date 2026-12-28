import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as filestore from "./filestore";
import { abs, newLeadTask, newWorkspace, open, setup, tempDir, wsName } from "./helpers.test";

setup();

type Row = Record<string, unknown>;
type State = { workspaces: Row[]; tasks: Row[] };

const read = (dir: string) => JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")) as State;

// saved はワークスペース 2 つとタスク 2 件を保存した置き場所。edit で中身を崩す。
async function saved(edit: (st: State) => void) {
  const dir = tempDir();
  const s = open(abs(dir));
  const tasks = [newLeadTask(), newLeadTask()] as const;
  for (const t of tasks) await s.tasks().save(t);
  await s.workspaces().save(newWorkspace());
  await s.workspaces().save({ ...newWorkspace(), name: wsName("other") });
  const st = read(dir);
  edit(st);
  writeFileSync(path.join(dir, "state.json"), JSON.stringify(st), { mode: 0o600 });
  return { dir, healthy: tasks[1], st };
}

const first = (v: unknown): Row => (v as Row[])[0] ?? {};

describe("1 件だけ読めないとき", () => {
  // 知らない項目と、いつもは書かない空の項目も、崩した行に残す
  const spoil = (row: Row, over: Row) => Object.assign(row, { future: { a: [1, null] }, title: "" }, over);
  const tasks: [string, (t: Row) => void][] = [
    ["タスクの値", (t) => spoil(t, { dir: "x" })],
    ["タスクの ID", (t) => spoil(t, { id: "x" })],
    ["タスクの型", (t) => spoil(t, { name: 5 })],
    ["エージェントの値", (t) => spoil(first(t["agents"]), { worktree: "x" })],
    ["エージェントの型", (t) => spoil(first(t["agents"]), { branch: 5 })],
    ["リードの値", (t) => spoil(t["lead"] as Row, { worktree: "x" })],
    ["チェックアウトの値", (t) => spoil(first(t["checkouts"]), { repo: "x" })],
  ];
  for (const [name, edit] of tasks) {
    test(`${name}が壊れていれば、そのタスクだけを除き、保存しても元のまま残す`, async () => {
      const { dir, healthy, st } = await saved((x) => edit(first(x.tasks)));
      const { store: s, warning } = filestore.open(abs(dir));
      expect(warning).toBe("");
      expect(await s.tasks().list()).toEqual([healthy]);
      expect((await s.tasks().unreadable()).length).toBe(1);

      await s.tasks().update(healthy.id, (cur) => cur.archive());
      const added = newLeadTask();
      await s.tasks().save(added);
      await s.tasks().delete(healthy.id);
      const after = read(dir);
      expect(JSON.stringify(after.tasks[0])).toBe(JSON.stringify(st.tasks[0]));
      expect(after.tasks.slice(1).map((t) => t["id"])).toEqual([added.id.toString()]);
      expect(readdirSync(dir).filter((n) => n.includes("broken"))).toEqual([]);
    });
  }

  test("読めないタスクの記録から、読み取れた文字列だけを渡す", async () => {
    const { dir, st } = await saved((x) => {
      spoil(first(x.tasks), { id: "x" });
      spoil(x.tasks[1] ?? {}, { name: 5, dir: 5 });
    });
    const got = await open(abs(dir)).tasks().unreadable();
    expect<unknown>(got.map(({ workspace, name, dir }) => ({ workspace, name, dir }))).toEqual([
      { workspace: st.tasks[0]?.["workspace"], name: st.tasks[0]?.["name"], dir: st.tasks[0]?.["dir"] },
      { workspace: st.tasks[1]?.["workspace"], name: undefined, dir: undefined },
    ]);
  });

  test("行がオブジェクトでなくても、残りを読み、元のまま残す", async () => {
    const { dir, healthy } = await saved((x) => x.tasks.splice(0, 1, "x" as unknown as Row));
    const s = open(abs(dir));
    expect(await s.tasks().list()).toEqual([healthy]);
    await s.workspaces().markImported();
    expect(read(dir).tasks[0]).toBe("x" as unknown as Row);
  });

  for (const [name, over] of [
    ["値", { dir: "x" }],
    ["型", { repos: 5 }],
  ] as const) {
    test(`ワークスペースの${name}が壊れていれば、それだけを除き、保存しても元のまま残す`, async () => {
      const { dir, st } = await saved((x) => spoil(first(x.workspaces), over));
      const { store: s, warning } = filestore.open(abs(dir));
      expect(warning).toBe("");
      expect((await s.workspaces().list()).map((w) => w.name)).toEqual([wsName("other")]);
      expect((await s.tasks().list()).length).toBe(2);
      expect((await s.workspaces().unreadable()).map((u) => u.name)).toEqual([newWorkspace().name.toString()]);
      await expect(s.workspaces().find(newWorkspace().name)).rejects.toThrow("が壊れています: ");

      await s.workspaces().update(wsName("other"), (cur) => ({ ...cur, sandbox: false }));
      const after = read(dir);
      expect(JSON.stringify(after.workspaces[0])).toBe(JSON.stringify(st.workspaces[0]));
      expect(after.workspaces[1]?.["sandbox"]).toBe(false);
      await s.workspaces().delete(wsName("other"));
      expect(read(dir).workspaces.length).toBe(1);
    });
  }
});
