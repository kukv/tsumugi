import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NotFoundError } from "../../domain/errors";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import { abs, open, setup, tempDir, wsName } from "./helpers.test";
import { decodeWorkspaceRow } from "./workspace";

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
    expect(decodeWorkspaceRow({ name: "w", specReview: null }).specReview).toBe(true);
  });

  test("specReview が真偽値でなければ壊れたデータ", () => {
    expect(() => decodeWorkspaceRow({ name: "w", specReview: "no" })).toThrow(
      "json: cannot unmarshal string into Go value workspaceRow.specReview of type bool",
    );
    expect(() => decodeWorkspaceRow({ name: "w", specReview: "no" })).not.toThrow(NotFoundError);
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
    expect(decodeWorkspaceRow({ name: "w", sandbox: null }).sandbox).toBe(true);
  });

  test("sandbox が真偽値でなければ壊れたデータ", () => {
    expect(() => decodeWorkspaceRow({ name: "w", sandbox: "no" })).toThrow(
      "json: cannot unmarshal string into Go value workspaceRow.sandbox of type bool",
    );
    expect(() => decodeWorkspaceRow({ name: "w", sandbox: "no" })).not.toThrow(NotFoundError);
  });
});
