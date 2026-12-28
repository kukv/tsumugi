import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import { ConflictError, quote, ValidationError } from "../errors";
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

describe("TestWorkspaceNewTitle", () => {
  const ok: [string, string][] = [
    ["  自宅 の 仕事  ", "自宅 の 仕事"],
    ["a/b", "a/b"],
    [".hidden", ".hidden"],
    // 絵文字は UTF-16 では 2 単位なので、s.length で数えると上限を超えてしまう
    ["😀".repeat(100), "😀".repeat(100)],
  ];
  for (const [raw, want] of ok) {
    test(quote(raw), () => {
      expect(workspace.newTitle(raw).toString()).toBe(want);
    });
  }
  const ng: [string, string][] = [
    ["", "入力が正しくありません: ワークスペースの名前を入力してください"],
    [" \u3000", "入力が正しくありません: ワークスペースの名前を入力してください"],
    ["a\nb", "入力が正しくありません: ワークスペースの名前に改行などの制御文字は使えません"],
    ["あ".repeat(101), "入力が正しくありません: ワークスペースの名前は 100 文字までです"],
  ];
  for (const [raw, msg] of ng) {
    test(quote(raw), () => {
      expect(() => workspace.newTitle(raw)).toThrow(ValidationError);
      expect(() => workspace.newTitle(raw)).toThrow(msg);
    });
  }
});

const ws = (name: string, title = "") =>
  workspace.open(
    workspace.newName(name),
    fspath.newAbs(fspathtest.path(`/w/${name}`)),
    [],
    true,
    true,
    title === "" ? undefined : workspace.newTitle(title),
  );

describe("TestWorkspaceRename", () => {
  test("表示名だけが変わり、作ったときの名前に戻すと付けていない状態に戻る", () => {
    const home = ws("home");
    expect(workspace.displayName(home)).toBe("home");
    const renamed = workspace.rename(home, workspace.newTitle("自宅"), [home]);
    expect(renamed).toEqual({ ...home, title: workspace.newTitle("自宅") });
    expect(workspace.displayName(renamed)).toBe("自宅");
    expect(workspace.rename(renamed, workspace.newTitle("home"), [renamed])).toEqual(home);
  });

  test("自分の大文字と小文字だけを変えられる", () => {
    const home = ws("home");
    expect(workspace.displayName(workspace.rename(home, workspace.newTitle("Home"), [home]))).toBe("Home");
  });

  test("ほかのワークスペースが見せている名前は、大文字と小文字だけが違っても ConflictError", () => {
    const home = ws("home");
    for (const other of [ws("work"), ws("other", "work")]) {
      const run = () => workspace.rename(home, workspace.newTitle("Work"), [home, other]);
      expect(run).toThrow(ConflictError);
      expect(run).toThrow("いまの状態ではできません: 同じ名前のワークスペースがあります: Work");
    }
  });
});

describe("TestWorkspaceRequireCreatable", () => {
  test("見せている名前とも、作ったときの名前ともぶつからなければ通る", () => {
    expect(() => workspace.requireCreatable(workspace.newName("blog"), [ws("home", "work")], [])).not.toThrow();
  });

  test("見せている名前とぶつかれば ConflictError", () => {
    const run = () => workspace.requireCreatable(workspace.newName("Work"), [ws("home", "work")], []);
    expect(run).toThrow(ConflictError);
    expect(run).toThrow("いまの状態ではできません: 同じ名前のワークスペースがあります: Work");
  });

  test("名前を変えたワークスペースの、作ったときの名前とぶつかれば ConflictError", () => {
    const run = () => workspace.requireCreatable(workspace.newName("Home"), [ws("home", "work")], []);
    expect(run).toThrow(ConflictError);
    expect(run).toThrow(
      "いまの状態ではできません: 『Home』は、ワークスペース『work』が作ったときの名前なので使えません",
    );
  });

  test("読めないワークスペースの、作ったときの名前か表示名とぶつかれば ConflictError", () => {
    const broken = [{ name: "home", title: "自宅", reason: "x" }];
    for (const raw of ["Home", "自宅"]) {
      expect(() => workspace.requireCreatable(workspace.newName(raw), [], broken)).toThrow(
        new ConflictError(`同じ名前のワークスペースがあります: ${raw}`),
      );
    }
    expect(() => workspace.requireCreatable(workspace.newName("blog"), [], broken)).not.toThrow();
  });
});
