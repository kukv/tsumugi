import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import { quote, ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";
import * as repo from "../repo/repo";
import * as workspace from "./workspace";

describe("TestWorkspaceNewName", () => {
  for (const raw of ["", "a/b", ".hidden"]) {
    test(quote(raw), () => {
      expect(() => workspace.newName(raw)).toThrow(ValidationError);
      expect(() => workspace.newName(raw)).toThrow(
        `入力が正しくありません: ワークスペースの名前 ${quote(raw)} は使えません`,
      );
    });
  }
  test(quote("work"), () => {
    expect(workspace.newName("work").toString()).toBe("work");
  });
});

describe("TestWorkspaceOpenSortsAndDedups", () => {
  test("WorkspaceOpenSortsAndDedups", () => {
    const name = workspace.newName("work");
    const dir = fspath.newAbs(fspathtest.path("/w/work"));
    const mk = (s: string) => repo.newPath(fspathtest.path(s));
    const input = [
      mk("/ghq/github.com/b/y"),
      mk("/ghq/github.com/a/x"),
      mk("/ghq/github.com/b/y"),
      mk("/ghq/github.com/b/Y"),
    ];
    const ws = workspace.open(name, dir, input);
    expect(ws.repos).toEqual([mk("/ghq/github.com/a/x"), mk("/ghq/github.com/b/Y")]);
    expect(input[0]).toEqual(mk("/ghq/github.com/b/y"));
    expect(input).toHaveLength(4);
    // 大文字と小文字だけが違うものは、間に別のリポが並んでもまとまる
    const mixed = workspace.open(name, dir, [mk("/g/B"), mk("/g/C"), mk("/g/b")]);
    expect(mixed.repos).toEqual([mk("/g/B"), mk("/g/C")]);
  });
});

describe("TestWorkspaceSpecReview", () => {
  test("open の既定は承認が要る。withSpecReview は specReview だけを変える", () => {
    const name = workspace.newName("work");
    const dir = fspath.newAbs(fspathtest.path("/w/work"));
    const repos = [repo.newPath(fspathtest.path("/ghq/github.com/a/x"))];
    const ws = workspace.open(name, dir, repos);
    expect(ws.specReview).toBe(true);
    const off = workspace.withSpecReview(ws, false);
    expect(off).toEqual({ ...ws, specReview: false });
    expect(ws.specReview).toBe(true); // 元の値は変えない
    expect(workspace.open(name, dir, repos, false).specReview).toBe(false);
  });
});

describe("TestWorkspaceSandbox", () => {
  test("open の既定はサンドボックスを使う。withSandbox は sandbox だけを変える", () => {
    const name = workspace.newName("work");
    const dir = fspath.newAbs(fspathtest.path("/w/work"));
    const repos = [repo.newPath(fspathtest.path("/ghq/github.com/a/x"))];
    const ws = workspace.open(name, dir, repos);
    expect(ws.sandbox).toBe(true);
    const off = workspace.withSandbox(ws, false);
    expect(off).toEqual({ ...ws, sandbox: false });
    expect(ws.sandbox).toBe(true); // 元の値は変えない
    expect(workspace.open(name, dir, repos, true, false).sandbox).toBe(false);
  });
});
