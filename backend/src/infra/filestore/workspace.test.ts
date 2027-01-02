import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import { abs, open, setup, tempDir, wsName } from "./helpers.test";
import { parse } from "./schema";
import { workspaceRow } from "./workspace";

setup();

describe("TestWorkspaceDelete", () => {
  test("WorkspaceDelete", async () => {
    const dir = abs(tempDir());
    const s = open(dir);
    const keep = workspace.open(wsName("keep"), fspathtest.abs("/w/keep"), []);
    const drop = workspace.open(wsName("drop"), fspathtest.abs("/w/drop"), []);
    for (const w of [keep, drop]) {
      await s.workspaces().save(w);
    }
    await s.workspaces().delete(drop.name);
    const list = await open(dir).workspaces().list();
    expect(list.length).toBe(1);
    expect(list[0]?.name).toEqual(keep.name);
  });
});

describe("TestWorkspaceDeleteMissing", () => {
  test("WorkspaceDeleteMissing", async () => {
    const s = open(abs(tempDir()));
    await expect(s.workspaces().delete(wsName("nope"))).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.workspaces().delete(wsName("nope"))).rejects.toThrow("見つかりません: workspace nope");
  });
});

describe("TestWorkspaceSpecReviewRoundTrip", () => {
  type Row = { workspaces: Record<string, unknown>[] };
  const stateOf = (dir: string): Row => JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")) as Row;

  test("承認が要らなければ specReview: false を書き、読み戻すと false", async () => {
    const dir = abs(tempDir());
    const w = workspace.withSpecReview(workspace.open(wsName("w"), fspathtest.abs("/w/w"), []), false);
    await open(dir).workspaces().save(w);
    expect(stateOf(dir.toString()).workspaces[0]?.["specReview"]).toBe(false);
    expect(await open(dir).workspaces().find(w.name)).toEqual(w);
  });

  test("承認が要れば specReview を書かず、項目の無い古い行は要るで読む", async () => {
    const dir = abs(tempDir());
    const w = workspace.open(wsName("w"), fspathtest.abs("/w/w"), []);
    await open(dir).workspaces().save(w);
    expect("specReview" in (stateOf(dir.toString()).workspaces[0] ?? {})).toBe(false);
    expect((await open(dir).workspaces().find(w.name)).specReview).toBe(true);
  });

  test("specReview: null は要るで読む", () => {
    expect(parse(workspaceRow, { name: "w", specReview: null }).specReview).toBeUndefined();
  });

  test("specReview が真偽値でなければ壊れたデータ", () => {
    expect(() => parse(workspaceRow, { name: "w", specReview: "no" })).toThrow(
      "specReview: Invalid input: expected boolean, received string",
    );
    expect(() => parse(workspaceRow, { name: "w", specReview: "no" })).not.toThrow(NotFoundError);
  });
});

describe("TestWorkspaceSandboxRoundTrip", () => {
  type Row = { workspaces: Record<string, unknown>[] };
  const stateOf = (dir: string): Row => JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")) as Row;

  test("サンドボックスを外せば sandbox: false を書き、読み戻すと false", async () => {
    const dir = abs(tempDir());
    const w = workspace.withSandbox(workspace.open(wsName("w"), fspathtest.abs("/w/w"), []), false);
    await open(dir).workspaces().save(w);
    expect(stateOf(dir.toString()).workspaces[0]?.["sandbox"]).toBe(false);
    expect(await open(dir).workspaces().find(w.name)).toEqual(w);
  });

  test("使うなら sandbox を書かず、項目の無い古い行は使うで読む", async () => {
    const dir = abs(tempDir());
    const w = workspace.open(wsName("w"), fspathtest.abs("/w/w"), []);
    await open(dir).workspaces().save(w);
    expect("sandbox" in (stateOf(dir.toString()).workspaces[0] ?? {})).toBe(false);
    expect((await open(dir).workspaces().find(w.name)).sandbox).toBe(true);
  });

  test("sandbox: null は使うで読む", () => {
    expect(parse(workspaceRow, { name: "w", sandbox: null }).sandbox).toBeUndefined();
  });

  test("sandbox が真偽値でなければ壊れたデータ", () => {
    expect(() => parse(workspaceRow, { name: "w", sandbox: "no" })).toThrow(
      "sandbox: Invalid input: expected boolean, received string",
    );
    expect(() => parse(workspaceRow, { name: "w", sandbox: "no" })).not.toThrow(NotFoundError);
  });
});

describe("TestWorkspaceTitleRoundTrip", () => {
  const read = (dir: string): string => readFileSync(path.join(dir, "state.json"), "utf8");
  type Row = { workspaces: Record<string, unknown>[] };

  test("付ければ書いて読み戻せ、付けていなければ書かず、項目の無い古い行も読める", async () => {
    const dir = abs(tempDir());
    const plain = workspace.open(wsName("plain"), fspathtest.abs("/w/plain"), []);
    const titled = workspace.rename(
      workspace.open(wsName("titled"), fspathtest.abs("/w/titled"), []),
      workspace.newTitle("自宅"),
      [],
    );
    const s = open(dir);
    await s.workspaces().save(plain);
    await s.workspaces().save(titled);
    const rows = (JSON.parse(read(dir.toString())) as Row).workspaces;
    expect("title" in (rows[0] ?? {})).toBe(false);
    expect(rows[1]?.["title"]).toBe("自宅");
    expect(await open(dir).workspaces().list()).toEqual([plain, titled]);
  });
});

describe("TestWorkspaceUpdate", () => {
  const w = workspace.open(wsName("w"), fspathtest.abs("/w/w"), []);
  const title = workspace.newTitle("自宅");

  test("同時に別のものを変えても、どちらも残る", async () => {
    const dir = abs(tempDir());
    const r = open(dir).workspaces();
    await r.save(w);
    const [, got] = await Promise.all([
      r.update(w.name, (cur) => workspace.withSandbox(cur, false)),
      r.update(w.name, (cur, all) => workspace.rename(cur, title, all)),
    ]);
    const want = { ...w, sandbox: false, title };
    expect(got).toEqual(want);
    expect(await open(dir).workspaces().list()).toEqual([want]);
  });

  test("fn が投げたら state.json は変わらない", async () => {
    const dir = abs(tempDir());
    const r = open(dir).workspaces();
    await r.save(w);
    await r.save(workspace.open(wsName("other"), fspathtest.abs("/w/other"), []));
    const before = readFileSync(path.join(dir.toString(), "state.json"), "utf8");
    const other = workspace.newTitle("other");
    await expect(r.update(w.name, (cur, all) => workspace.rename(cur, other, all))).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(readFileSync(path.join(dir.toString(), "state.json"), "utf8")).toBe(before);
    expect(await r.find(w.name)).toEqual(w);
  });

  test("居ない名前は NotFoundError", async () => {
    const r = open(abs(tempDir())).workspaces();
    await expect(r.update(w.name, (cur) => cur)).rejects.toThrow("見つかりません: workspace w");
  });
});

test("グループを書いた順で読み戻し、空の一覧は行に書かない", async () => {
  const dir = abs(tempDir());
  const r = open(dir).workspaces();
  const empty = workspace.open(wsName("empty"), fspathtest.abs("/w/empty"), []);
  const work = workspace.open(wsName("work"), fspathtest.abs("/w/work"), []);
  const groups = ["Login", "Billing"].map((title) => ({
    id: workspace.newGroupID(),
    title: workspace.newGroupTitle(title),
  }));
  await r.save(empty);
  await r.save({ ...work, groups });

  const state = JSON.parse(readFileSync(path.join(dir.toString(), "state.json"), "utf8")) as {
    workspaces: Record<string, unknown>[];
  };
  expect(state.workspaces[0]).not.toHaveProperty("groups");
  expect(state.workspaces[1]?.["groups"]).toEqual(
    groups.map(({ id, title }) => ({ id: id.toString(), title: title.toString() })),
  );
  expect((await open(dir).workspaces().find(empty.name)).groups).toEqual([]);
  expect((await open(dir).workspaces().find(work.name)).groups).toEqual(groups);
});
