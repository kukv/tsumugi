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
      task.requireNoTasksIn(home, [taskIn("home-lab", "fix-a"), taskIn("home-lab", "fix-b"), taskIn("other", "fix-c")]);
    expect(f).toThrow(ConflictError);
    expect(f).toThrow(new ConflictError("タスクが残っています: fix-a, fix-b"));
  });
});

describe("TestRequireNoTasksInEmpty", () => {
  test("RequireNoTasksInEmpty", () => {
    const home = workspace.newName("home-lab");
    expect(() => task.requireNoTasksIn(home, [taskIn("other", "fix-c")])).not.toThrow();
  });
});
