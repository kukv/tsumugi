import { describe, expect, test } from "bun:test";
import { ConflictError } from "../errors";
import * as workspace from "../workspace/workspace";
import { mustTaskName, newAgent, newWorkspace, legacySolo } from "./helpers.test";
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

describe("requireNoTasksIn と読めないタスク", () => {
  const home = workspace.newName("home-lab");
  const broken = (over: Partial<task.Unreadable>): task.Unreadable => ({
    workspace: "home-lab",
    name: "fix-login",
    title: undefined,
    reason: "x",
    ...over,
  });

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
