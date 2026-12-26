import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError, quote, ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";
import {
  addPlanned,
  agentAt,
  mustBranch,
  mustCheckout,
  mustTaskName,
  newAgent,
  newWorkspace,
  orch,
  orchestratedTask,
  mustName,
} from "./helpers.test";
import * as task from "./task";

describe("TestTaskCreateSolo", () => {
  test("TaskCreateSolo", () => {
    const ws = newWorkspace();
    const a = newAgent("tsumugi");
    const tk = task.createSolo(task.newID(), ws, mustTaskName("feature/login"), a);
    expect(tk.isSolo()).toBe(true);
    expect(tk.dir.toString()).toBe(fspathtest.path("/w/work/tasks/feature-login"));
    expect(tk.agents).toHaveLength(1);
    expect(tk.workspace.equals(ws.name)).toBe(true);
  });
});

describe("TestTaskReplaceAgent", () => {
  test("TaskReplaceAgent", () => {
    const a = newAgent("tsumugi");
    const tk = task.createSolo(task.newID(), newWorkspace(), mustTaskName("x"), a);

    const other = newAgent("other");
    expect(() => tk.replaceAgent(other)).toThrow(NotFoundError); // 知らない ID
    expect(() => tk.replaceAgent(other)).toThrow(`見つかりません: agent ${other.id.toString()}`);
    const s = agent.newSessionID("sess");
    const got = tk.replaceAgent(a.withSession(s));
    expect(agentAt(got, 0).session().ok).toBe(true); // 置き換わった
    expect(agentAt(tk, 0).session().ok).toBe(false); // 元の Task の agents は書き換わらない
  });
});

describe("TestTaskBlockers", () => {
  test("TaskBlockers", () => {
    const a = newAgent("a");
    const b = newAgent("b");
    let tk = task.createSolo(task.newID(), newWorkspace(), mustTaskName("x"), a);
    tk = tk.with({ agents: [...tk.agents, b] });

    const dirty = new Map([[b.worktree.toString(), new task.Dirtiness({ uncommitted: ["main.go"] })]]);
    const blockers = tk.blockers(dirty);
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.name).toEqual(b.name);
    expect(blockers[0]?.worktree).toEqual(b.worktree);
    expect(() => tk.requireClosable(dirty)).toThrow(ConflictError);
    expect(() => tk.requireClosable(dirty)).toThrow(
      "いまの状態ではできません: 未コミットか未 push の変更がある worktree が 1 個あります（最初: b）",
    );
    // 未 push
    expect(() => tk.requireClosable(new Map([[b.worktree.toString(), new task.Dirtiness({ unpushed: 1 })]]))).toThrow(
      ConflictError,
    );
    // 全部 clean
    expect(() => tk.requireClosable(new Map())).not.toThrow();
  });
});

describe("TestBlockersIncludeIdleCheckouts", () => {
  test("BlockersIncludeIdleCheckouts", () => {
    let tk = orchestratedTask("github.com/kukv/aurora", "github.com/kukv/warden-tf");
    const p = tk.planSpawn(mustCheckout(tk, "aurora"), mustBranch("feature/x"), false);
    tk = addPlanned(tk, p);
    const idle = mustCheckout(tk, "warden-tf");

    const ws = tk.worktrees();
    expect(ws).toHaveLength(2);
    expect(ws[0]?.name.toString()).toBe("aurora");
    expect(ws[0]?.branch).toEqual(mustBranch("feature/x"));
    expect(ws[1]?.name).toEqual(idle.name);
    expect(ws[1]?.dir).toEqual(idle.worktree);
    expect(ws[1]?.repoDir).toEqual(idle.repoDir);
    expect(ws[1]?.branch.isZero()).toBe(true);

    const dirty = new Map([
      [idle.worktree.toString(), new task.Dirtiness({ uncommitted: ["main.tf"] })],
      [tk.dir.toString(), new task.Dirtiness({ uncommitted: ["notes.md"] })], // オーケストレーターの場所は数えない
    ]);
    const blockers = tk.blockers(dirty);
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.name).toEqual(idle.name);
    expect(blockers[0]?.worktree).toEqual(idle.worktree);
    expect(() => tk.requireClosable(dirty)).toThrow(ConflictError);
  });
});

describe("TestWorktreesCheckoutBranch", () => {
  test("WorktreesCheckoutBranch", () => {
    const br = mustBranch("fix-login");
    const tk = orchestratedTask("github.com/kukv/aurora").giveCheckoutBranch(mustName("aurora"), br);
    expect(tk.worktrees()[0]?.branch).toEqual(br);
  });
});

describe("TestParseModeAcceptsBoth", () => {
  for (const raw of ["solo", "orchestrated"]) {
    test(quote(raw), () => {
      expect(task.parseMode(raw)).toBe(raw as task.Mode);
    });
  }
  test(quote("team"), () => {
    expect(() => task.parseMode("team")).toThrow(ValidationError);
    expect(() => task.parseMode("team")).toThrow('入力が正しくありません: タスクの進め方 "team" が正しくありません');
  });
});

describe("TestCreateOrchestrated", () => {
  test("CreateOrchestrated", () => {
    let tk = orchestratedTask("github.com/kukv/aurora");
    expect(tk.isOrchestrated()).toBe(true);
    expect(tk.isSolo()).toBe(false);
    expect(tk.agents).toHaveLength(0);
    expect(tk.checkouts).toHaveLength(1);
    expect(tk.dir.toString()).toBe(fspathtest.path("/w/work/tasks/feature-x"));
    const p = tk.planSpawn(mustCheckout(tk, "aurora"), mustBranch("feature/x"), false);
    tk = addPlanned(tk, p);
    const m = tk.members();
    expect(m).toHaveLength(2);
    expect(m[0]?.id).toEqual(orch(tk).id);
    expect(m[1]?.id).toEqual(agentAt(tk, 0).id);
  });
});

describe("TestAgentFindsOrchestrator", () => {
  test("AgentFindsOrchestrator", () => {
    const tk = orchestratedTask("github.com/kukv/aurora");
    const o = orch(tk);
    expect(tk.agent(o.id).id).toEqual(o.id);
    const s = agent.newSessionID("sess");
    const got = tk.replaceAgent(o.withSession(s));
    expect(orch(got).session().ok).toBe(true); // オーケストレーターが置き換わった
    expect(orch(tk).session().ok).toBe(false); // 元の Task のオーケストレーターは書き換わらない
  });
});

describe("TestSoloHasNoOrchestrator", () => {
  test("SoloHasNoOrchestrator", () => {
    const tk = task.createSolo(task.newID(), newWorkspace(), mustTaskName("x"), newAgent("tsumugi"));
    expect(tk.members()).toHaveLength(1);
    expect(tk.orchestrator.ok).toBe(false);
    // agent.ID には空の値が無いので、このタスクにいない ID で引く
    const stranger = newAgent("tsumugi");
    expect(() => tk.agent(stranger.id)).toThrow(NotFoundError);
    expect(() => tk.replaceAgent(stranger)).toThrow(NotFoundError);
  });
});

describe("Review Focus", () => {
  // Blockers の Map のキーは fspath.Abs の toString()。タスクが持つのとは別に作った同じパスで引いても見つかる
  test("別に作った同じパスの Abs で組んだ Map でも、同じ blockers になる", () => {
    let tk = orchestratedTask("github.com/kukv/aurora", "github.com/kukv/warden-tf");
    tk = addPlanned(tk, tk.planSpawn(mustCheckout(tk, "aurora"), mustBranch("feature/x"), false));
    const own = new Map([
      [agentAt(tk, 0).worktree.toString(), new task.Dirtiness({ unpushed: 2 })],
      [mustCheckout(tk, "warden-tf").worktree.toString(), new task.Dirtiness({ uncommitted: ["main.tf"] })],
    ]);
    const separate = new Map([
      [
        fspath.newAbs(fspathtest.path("/w/work/tasks/feature-x/aurora")).toString(),
        new task.Dirtiness({ unpushed: 2 }),
      ],
      [
        fspath.newAbs(fspathtest.path("/w/work/tasks/feature-x/warden-tf/")).toString(),
        new task.Dirtiness({ uncommitted: ["main.tf"] }),
      ],
    ]);
    const want = tk.blockers(own);
    expect(want).toHaveLength(2);
    expect(tk.blockers(separate)).toEqual(want);
  });
});
