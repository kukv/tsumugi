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
