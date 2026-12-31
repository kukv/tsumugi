import { describe, expect, test } from "bun:test";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError, quote, ValidationError } from "../errors";
import * as fspath from "../fspath/fspath";
import * as workspace from "../workspace/workspace";
import {
  addPlanned,
  agentAt,
  mustBranch,
  mustCheckout,
  mustTaskName,
  newAgent,
  newWorkspace,
  leadOf,
  leadTask,
  mustName,
  legacySolo,
} from "./helpers.test";
import * as task from "./task";

describe("TestTaskReplaceAgent", () => {
  test("TaskReplaceAgent", () => {
    const a = newAgent("tsumugi");
    const tk = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), a);

    const other = newAgent("other");
    expect(() => tk.replaceAgent(other)).toThrow(NotFoundError); // 知らない ID
    expect(() => tk.replaceAgent(other)).toThrow(`見つかりません: agent ${other.id.toString()}`);
    const s = agent.newSessionID("sess");
    const got = tk.replaceAgent(a.withSession(s));
    expect(agentAt(got, 0).session()).toBeDefined(); // 置き換わった
    expect(agentAt(tk, 0).session()).toBeUndefined(); // 元の Task の agents は書き換わらない
  });
});

describe("TestTaskBlockers", () => {
  test("TaskBlockers", () => {
    const a = newAgent("a");
    const b = newAgent("b");
    let tk = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), a);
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
    // 中身のあるサブモジュールは知らせるが、閉じるのは断らない
    const sub = new Map([[b.worktree.toString(), new task.Dirtiness({ submodules: true })]]);
    expect(tk.blockers(sub).map((x) => x.name)).toEqual([b.name]);
    expect(() => tk.requireClosable(sub)).not.toThrow();
  });
});

describe("TestBlockersIncludeIdleCheckouts", () => {
  test("BlockersIncludeIdleCheckouts", () => {
    let tk = leadTask("github.com/kukv/aurora", "github.com/kukv/warden-tf");
    const p = task.planSpawn(tk, mustCheckout(tk, "aurora"), mustBranch("feature/x"), false);
    tk = addPlanned(tk, p);
    const idle = mustCheckout(tk, "warden-tf");

    const ws = tk.worktrees();
    expect(ws).toHaveLength(2);
    expect(ws[0]?.name.toString()).toBe("aurora");
    expect(ws[0]?.branch).toEqual(mustBranch("feature/x"));
    expect(ws[1]?.name).toEqual(idle.name);
    expect(ws[1]?.dir).toEqual(idle.worktree);
    expect(ws[1]?.repoDir).toEqual(idle.repoDir);
    expect(ws[1]?.branch).toBeUndefined();

    const dirty = new Map([
      [idle.worktree.toString(), new task.Dirtiness({ uncommitted: ["main.tf"] })],
      [tk.dir.toString(), new task.Dirtiness({ uncommitted: ["notes.md"] })], // リードの場所は数えない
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
    const tk = task.giveCheckoutBranch(leadTask("github.com/kukv/aurora"), mustName("aurora"), br);
    expect(tk.worktrees()[0]?.branch).toEqual(br);
  });
});

describe("TestParseModeAcceptsBoth", () => {
  test("parseMode は solo と lead を受け付け、前の名前 orchestrated を lead にする", () => {
    expect(task.parseMode("solo")).toBe("solo");
    expect(task.parseMode("lead")).toBe("lead");
    expect(task.parseMode("orchestrated")).toBe("lead");
  });
  test(quote("team"), () => {
    expect(() => task.parseMode("team")).toThrow(ValidationError);
    expect(() => task.parseMode("team")).toThrow('入力が正しくありません: タスクの進め方 "team" が正しくありません');
  });
});

describe("TestCreateWithLead", () => {
  test("CreateWithLead", () => {
    let tk = leadTask("github.com/kukv/aurora");
    expect(tk.mode).toBe("lead");
    expect(tk.agents).toHaveLength(0);
    expect(tk.checkouts).toHaveLength(1);
    expect(tk.dir.toString()).toBe(fspathtest.path("/w/work/tasks/feature-x"));
    const p = task.planSpawn(tk, mustCheckout(tk, "aurora"), mustBranch("feature/x"), false);
    tk = addPlanned(tk, p);
    const m = tk.members();
    expect(m).toHaveLength(2);
    expect(m[0]?.id).toEqual(leadOf(tk).id);
    expect(m[1]?.id).toEqual(agentAt(tk, 0).id);
  });
});

describe("TestAgentFindsLead", () => {
  test("AgentFindsLead", () => {
    const tk = leadTask("github.com/kukv/aurora");
    const o = leadOf(tk);
    expect(tk.agent(o.id).id).toEqual(o.id);
    const s = agent.newSessionID("sess");
    const got = tk.replaceAgent(o.withSession(s));
    expect(leadOf(got).session()).toBeDefined(); // リードが置き換わった
    expect(leadOf(tk).session()).toBeUndefined(); // 元の Task のリードは書き換わらない
  });
});

describe("TestSoloHasNoLead", () => {
  test("SoloHasNoLead", () => {
    const tk = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), newAgent("tsumugi"));
    expect(tk.members()).toHaveLength(1);
    expect(tk.lead).toBeUndefined();
    // agent.ID には空の値が無いので、このタスクにいない ID で引く
    const stranger = newAgent("tsumugi");
    expect(() => tk.agent(stranger.id)).toThrow(NotFoundError);
    expect(() => tk.replaceAgent(stranger)).toThrow(NotFoundError);
  });
});

describe("Review Focus", () => {
  // Blockers の Map のキーは fspath.Abs の toString()。タスクが持つのとは別に作った同じパスで引いても見つかる
  test("別に作った同じパスの Abs で組んだ Map でも、同じ blockers になる", () => {
    let tk = leadTask("github.com/kukv/aurora", "github.com/kukv/warden-tf");
    tk = addPlanned(tk, task.planSpawn(tk, mustCheckout(tk, "aurora"), mustBranch("feature/x"), false));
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

describe("TestApprove", () => {
  // 承認待ちのエージェント aurora と nimbus がいるタスク
  const pendingTask = (): task.Task => {
    let tk = leadTask("aurora", "nimbus");
    for (const n of ["aurora", "nimbus"]) {
      const p = task.planSpawn(tk, mustCheckout(tk, n), mustBranch(`feat/${n}`), false);
      const a = agent.newAgent(
        agent.newID(),
        p.name,
        p.checkout.repo,
        p.checkout.repoDir,
        p.worktree,
        p.branch,
        p.checkout.base,
        "pending",
      );
      tk = task.addAgent(tk, a);
    }
    return tk;
  };

  test("名前のエージェントだけを承認済みにし、元のタスクは変えない", () => {
    const tk = pendingTask();
    const got = tk.approve(mustName("aurora"));
    expect(got.agents.map((a) => a.approval)).toEqual(["approved", "pending"]);
    expect(got.agents.map((a) => a.id)).toEqual(tk.agents.map((a) => a.id));
    expect(tk.agents.map((a) => a.approval)).toEqual(["pending", "pending"]);
  });

  test("承認済みにもう一度呼んでも同じ値で投げない", () => {
    const once = pendingTask().approve(mustName("aurora"));
    expect(once.approve(mustName("aurora"))).toEqual(once);
  });

  test("リードの名前は ConflictError", () => {
    const tk = pendingTask();
    expect(() => tk.approve(mustName("lead"))).toThrow(ConflictError);
    expect(() => tk.approve(mustName("lead"))).toThrow("いまの状態ではできません: リードの spec は承認しません");
    expect(() => tk.approve(mustName("orchestrator"))).toThrow(ConflictError);
  });

  test("awaitingApproval は承認待ちなら真、承認済みなら偽", () => {
    const tk = pendingTask();
    expect(tk.awaitingApproval(mustName("aurora"))).toBe(true);
    expect(tk.approve(mustName("aurora")).awaitingApproval(mustName("aurora"))).toBe(false);
  });

  test("awaitingApproval もリードの名前は ConflictError、居ない名前は NotFoundError", () => {
    const tk = pendingTask();
    expect(() => tk.awaitingApproval(mustName("lead"))).toThrow(ConflictError);
    expect(() => tk.awaitingApproval(mustName("stratus"))).toThrow(NotFoundError);
  });

  test("居ない名前は NotFoundError", () => {
    const tk = pendingTask();
    expect(() => tk.approve(mustName("stratus"))).toThrow(NotFoundError);
    expect(() => tk.approve(mustName("stratus"))).toThrow("見つかりません: エージェント stratus はいません");
  });

  test("approveAll は承認待ちのエージェントを全部承認済みにし、リードは変えない", () => {
    const tk = pendingTask();
    const got = tk.approveAll();
    expect(got.agents.map((a) => a.approval)).toEqual(["approved", "approved"]);
    expect(got.lead).toEqual(tk.lead);
    expect(tk.agents.map((a) => a.approval)).toEqual(["pending", "pending"]);
  });

  test("awaitingAny は承認待ちのエージェントがいれば真", () => {
    const tk = pendingTask();
    expect(tk.awaitingAny()).toBe(true);
    expect(tk.approve(mustName("aurora")).awaitingAny()).toBe(true);
    expect(tk.approveAll().awaitingAny()).toBe(false);
    expect(leadTask("aurora").awaitingAny()).toBe(false);
  });

  test("approvableIn は、承認を求めないワークスペースの、承認待ちのエージェントがいるタスクを返す", () => {
    const pending = pendingTask();
    const done = pending.approveAll();
    const other = pending.with({ id: task.newID(), workspace: workspace.newName("other") });
    const ws = workspace.withSpecReview(newWorkspace(), false);
    expect(task.approvableIn(ws, [pending, done, other]).map((t) => t.id)).toEqual([pending.id]);
  });

  test("approvableIn は、承認を求めるワークスペースなら空", () => {
    expect(task.approvableIn(newWorkspace(), [pendingTask()])).toEqual([]);
  });
});
