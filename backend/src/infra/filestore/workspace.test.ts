import { describe, expect, test } from "bun:test";
import { NotFoundError } from "../../domain/errors";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import { abs, open, setup, tempDir, wsName } from "./helpers.test";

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
