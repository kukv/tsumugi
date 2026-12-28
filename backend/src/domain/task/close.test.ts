import { describe, expect, test } from "bun:test";
import { ConflictError } from "../errors";
import type * as fspath from "../fspath/fspath";
import * as workspace from "../workspace/workspace";
import { mustAbs, mustTaskName, newAgent, newWorkspace, legacySolo } from "./helpers.test";
import * as task from "./task";

function taskIn(wsName: string, name: string): task.Task {
  const ws = workspace.newName(wsName);
  const tk = legacySolo(task.newID(), newWorkspace(), mustTaskName(name), newAgent("tsumugi"));
  return tk.with({ workspace: ws });
}

describe("TestRequireNoTasksInConflict", () => {
  test("RequireNoTasksInConflict", () => {
    const home = workspace.newName("home-lab");
    const f = () =>
      task.requireNoTasksIn(
        home,
        [taskIn("home-lab", "fix-a"), taskIn("home-lab", "fix-b"), taskIn("other", "fix-c")],
        [],
      );
    expect(f).toThrow(ConflictError);
    expect(f).toThrow(new ConflictError("タスクが残っています: fix-a, fix-b"));
  });
});

describe("TestRequireNoTasksInEmpty", () => {
  test("RequireNoTasksInEmpty", () => {
    const home = workspace.newName("home-lab");
    expect(() => task.requireNoTasksIn(home, [taskIn("other", "fix-c")], [])).not.toThrow();
  });
});

const broken = (over: Partial<task.Unreadable>): task.Unreadable => ({
  workspace: "home-lab",
  name: "fix-login",
  title: undefined,
  dir: undefined,
  reason: "x",
  ...over,
});

describe("requireNoTasksIn と読めないタスク", () => {
  const home = workspace.newName("home-lab");

  test("このワークスペースの読めないタスクが残っていれば断る", () => {
    const f = () =>
      task.requireNoTasksIn(home, [taskIn("home-lab", "fix-a")], [broken({}), broken({ name: undefined })]);
    expect(f).toThrow(
      new ConflictError("タスクが残っています: fix-a, 読み込めないタスク『fix-login』, 読み込めないタスク"),
    );
  });

  test("ほかのワークスペースのものと、どこのものか分からないものは数えない", () => {
    const others = [broken({ workspace: "other" }), broken({ workspace: undefined })];
    expect(() => task.requireNoTasksIn(home, [], others)).not.toThrow();
  });

  test("名前は表示名、作ったときの名前の順で使い、使えない表示名は飛ばす", () => {
    expect(task.unreadableName(broken({ title: "ログインの修正" }))).toBe("ログインの修正");
    expect(task.unreadableName(broken({ title: "あ".repeat(101) }))).toBe("fix-login");
    expect(task.unreadableName(broken({ title: " " }))).toBe("fix-login");
    expect(task.unreadableName(broken({ name: undefined }))).toBeUndefined();
  });
});

describe("unreadableDir", () => {
  const ws = workspace.open(workspace.newName("home-lab"), mustAbs("/ws/home-lab"), []);
  const recorded = mustAbs("/old/tasks/fix-a");
  const tests: [string, Partial<task.Unreadable>, fspath.Abs | undefined][] = [
    ["記録のパスを使う", { dir: recorded.toString() }, recorded],
    ["ほかのワークスペースのものでも、記録のパスを使う", { workspace: "other", dir: recorded.toString() }, recorded],
    ["パスが無ければ、名前から割り出す", { name: "fix login" }, mustAbs("/ws/home-lab/tasks/fix-login")],
    ["絶対パスでなければ、名前から割り出す", { dir: "x" }, mustAbs("/ws/home-lab/tasks/fix-login")],
    ["名前も無ければ分からない", { name: undefined }, undefined],
    ["名前が使えなければ分からない", { name: ".x" }, undefined],
    ["ほかのワークスペースの名前からは割り出さない", { workspace: "other" }, undefined],
    ["どのワークスペースのものか分からなければ割り出さない", { workspace: undefined }, undefined],
  ];
  for (const [name, over, want] of tests) {
    test(name, () => {
      expect(task.unreadableDir(broken(over), ws)).toEqual(want);
    });
  }
});
