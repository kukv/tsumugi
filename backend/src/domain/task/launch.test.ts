import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as agent from "../agent/agent";
import * as branch from "../branch/branch";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import * as repo from "../repo/repo";
import * as workspace from "../workspace/workspace";
import * as task from "./task";

const dir = fspathtest.abs("/ws/alpha/tasks/fix");
const main = branch.newName("main");

function pick(name: string): task.Pick {
  const p = repo.newPath(fspathtest.path(`/ghq/${name}`));
  return { repo: p, repoDir: p.dir(), base: main };
}

// aurora はエージェントに渡し、nimbus はリードが持つタスク。
function newTask() {
  const lead = agent.newLead(agent.newID(), dir);
  const p = pick("aurora");
  const aurora = agent.newAgent(
    agent.newID(),
    agent.newName("aurora"),
    p.repo,
    p.repoDir,
    dir.join("aurora"),
    undefined,
    main,
    "approved",
  );
  const t = new task.Task({
    id: task.newID(),
    workspace: workspace.newName("alpha"),
    name: task.newName("fix"),
    dir,
    mode: "lead",
    lead,
    agents: [aurora],
    checkouts: task.planCheckouts(dir, [p, pick("nimbus")]),
  });
  return { t, lead, aurora };
}

function caught(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe("launchTarget", () => {
  test("リードは自分の worktree も、エージェントの worktree も起動できる", () => {
    const { t, lead } = newTask();
    for (const name of ["aurora", "nimbus"]) {
      const got = task.launchTarget(t, lead.id, agent.newName(name));
      expect(got).toEqual({ name, dir: dir.join(name), repo: pick(name).repo });
    }
  });

  test("リードは名前を省けず、タスクに無い名前も使えない", () => {
    const { t, lead } = newTask();
    const omitted = caught(() => task.launchTarget(t, lead.id, undefined));
    expect(omitted).toBeInstanceOf(ValidationError);
    expect((omitted as Error).message).toBe("入力が正しくありません: 起動する worktree の名前を渡してください");
    const unknown = caught(() => task.launchTarget(t, lead.id, agent.newName("stratus")));
    expect(unknown).toBeInstanceOf(NotFoundError);
    expect((unknown as Error).message).toBe("見つかりません: worktree stratus はこのタスクにありません");
  });

  test("エージェントは担当の worktree だけ", () => {
    const { t, aurora } = newTask();
    expect(task.launchTarget(t, aurora.id, undefined).name).toBe("aurora");
    const other = caught(() => task.launchTarget(t, aurora.id, agent.newName("nimbus")));
    expect(other).toBeInstanceOf(ConflictError);
    expect((other as Error).message).toBe("いまの状態ではできません: 担当の worktree だけを起動できます");
  });

  test("アーカイブしたタスクでは起動できない", () => {
    const { t, lead } = newTask();
    expect(() => task.launchTarget(t.archive(), lead.id, agent.newName("nimbus"))).toThrow(
      "アーカイブ済みのタスクです",
    );
  });
});
