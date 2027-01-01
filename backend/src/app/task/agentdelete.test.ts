import { describe, expect, spyOn, test } from "bun:test";
import type * as agent from "../../domain/agent/agent";
import * as task from "../../domain/task/task";
import { at, caught, type Env, first, fixLogin, leadOf, leadTask, messageOf, newEnv, spawn } from "./helpers.test";

// closedTask は aurora に n 体のエージェントを作り、順に閉じたタスクを返す。
async function closedTask(e: Env, n: number): Promise<{ id: task.ID; agents: readonly agent.Agent[] }> {
  const { id } = await leadTask(e);
  for (let i = 0; i < n; i++) await spawn(e, id, "aurora");
  for (const a of (await e.tasks.find(id)).agents) await e.svc.closeAgent(a.id, true);
  await e.svc.sweepClosed();
  e.git.calls = [];
  e.pub.clear();
  return { id, agents: (await e.tasks.find(id)).agents };
}

const dirty = new task.Dirtiness({ uncommitted: ["?? a.log"] });

describe("deleteAgents", () => {
  test("worktree、取り込み済みのブランチ、記録を消し、タスクから外す", async () => {
    const e = newEnv();
    const { id, agents } = await closedTask(e, 1);
    const a = first(agents);

    expect(await e.svc.deleteAgents([a.id], false)).toEqual([]);
    expect(e.git.methods()).toEqual([
      "BranchDirtiness",
      "Dirtiness",
      "CountStray",
      "RemoveWorktree",
      "DeleteBranchIfMerged",
    ]);
    expect(e.dirs.has(a.worktree)).toBe(false);
    expect(e.launches.worktrees).toEqual([a.worktree]);
    expect(e.configRoots.removed).toEqual([a.id]);
    for (const d of [e.timeline, e.outbox, e.contexts, e.attachments]) expect(d.deleted).toEqual([a.id]);
    const saved = await e.tasks.find(id);
    expect([saved.agents, saved.checkouts.map((c) => c.name.toString())]).toEqual([[], ["stratus"]]);
    expect(e.pub.events()).toEqual([{ type: "TaskChanged", task: id }]);
    // もういなければ何もしない
    expect(await e.svc.deleteAgents([a.id], false)).toEqual([]);
  });

  test("失うものがあるものは消さずに返し、残りは消す。discard なら変更もブランチも消す", async () => {
    const e = newEnv();
    const { id, agents } = await closedTask(e, 3);
    const [a, b, c] = [at(agents, 0), at(agents, 1), at(agents, 2)];
    e.git.dirt.set(a.worktree.toString(), dirty);
    e.git.stray.set(b.worktree.toString(), 1);
    const branchOf = (x: agent.Agent) => x.branch?.toString() ?? "";
    for (const x of [b, c]) e.git.branchDirt.set(branchOf(x), new task.Dirtiness({ unpushed: 2 }));

    const kept = await e.svc.deleteAgents([a.id, b.id, c.id], false);
    expect(kept.map((r) => r.agent.id)).toEqual([a.id, b.id]);
    // ブランチの分と、どのブランチにも無い分を合わせる
    expect(kept.map((r) => r.dirtiness.unpushed)).toEqual([0, 3]);
    expect(await e.svc.checkDelete([a.id, b.id])).toEqual(kept);
    expect(e.timeline.deleted).toEqual([c.id]);
    expect(e.git.called("DeleteBranch")).toEqual([]);

    expect(await e.svc.deleteAgents([a.id], true)).toEqual([]);
    expect(e.git.called("DeleteBranch").map((x) => x.branch)).toEqual([fixLogin]);
    expect((await e.tasks.find(id)).agents.map((x) => x.id)).toEqual([b.id]);
  });

  test("失うものが無ければ、discard でも未 push のコミットをブランチに残す", async () => {
    const e = newEnv();
    const { agents } = await closedTask(e, 1);
    e.git.branchDirt.set(fixLogin.toString(), new task.Dirtiness({ unpushed: 2 }));
    expect(await e.svc.deleteAgents([first(agents).id], true)).toEqual([]);
    expect(e.git.called("DeleteBranch")).toEqual([]);
  });

  test("起動したアプリを止め、止まるまでに変更が増えていれば消さずに返す", async () => {
    const e = newEnv();
    const { id, agents } = await closedTask(e, 1);
    const a = first(agents);
    e.launches.running.add(a.worktree.toString());
    e.launches.onStop = () => e.git.dirt.set(a.worktree.toString(), dirty);
    expect((await e.svc.deleteAgents([a.id], false)).map((r) => r.dirtiness.uncommitted)).toEqual([["?? a.log"]]);
    expect(e.launches.worktrees).toEqual([a.worktree]);
    expect((await e.tasks.find(id)).agents).toHaveLength(1);
  });

  test("閉じていないものとリードは、何も消さずに断る", async () => {
    const e = newEnv();
    const tk = await leadTask(e);
    const a = await spawn(e, tk.id, "aurora");
    for (const id of [a.id, leadOf(tk).id]) {
      expect(messageOf(await caught(e.svc.deleteAgents([id], true)))).toBe(
        "いまの状態ではできません: クローズしていないエージェントは削除できません",
      );
    }
    expect(e.git.called("RemoveWorktree")).toEqual([]);
    expect(e.timeline.deleted).toEqual([]);
  });

  test("途中で失敗しても残りを続け、もう一度呼べば続きから片づく", async () => {
    const e = newEnv();
    const { id, agents } = await closedTask(e, 2);
    const [a, b] = [at(agents, 0), at(agents, 1)];
    const boom = new Error("boom");
    e.git.fail = (c) => (c.method === "DeleteBranchIfMerged" && c.branch?.equals(fixLogin) ? boom : undefined);
    expect(await caught(e.svc.deleteAgents([a.id, b.id], false))).toBe(boom);
    expect((await e.tasks.find(id)).agents.map((x) => x.id)).toEqual([a.id]);
    expect(e.dirs.has(a.worktree)).toBe(false);

    // worktree が無いので、再開はできない
    expect(messageOf(await caught(e.svc.reopenAgent(a.id)))).toBe(
      "いまの状態ではできません: worktree が無いエージェントは再開できません。削除してください",
    );
    e.git.fail = undefined;
    expect(await e.svc.deleteAgents([a.id], false)).toEqual([]);
    expect((await e.tasks.find(id)).agents).toEqual([]);
  });
});

describe("sweepClosed", () => {
  const left = async (e: Env, id: task.ID) => (await e.tasks.find(id)).agents.map((a) => a.name.toString());

  test("閉じるたびに、設定の数を超えた古いものを消す", async () => {
    const e = newEnv();
    e.settings.keepClosed = 2;
    const { id } = await closedTask(e, 4);
    expect(await left(e, id)).toEqual(["aurora-3", "aurora-4"]);
  });

  test("変更が残るものと、起動したアプリが動いているものは残し、代わりに新しいものを消さない", async () => {
    const e = newEnv();
    const { id, agents } = await closedTask(e, 4);
    e.git.dirt.set(at(agents, 0).worktree.toString(), dirty);
    e.launches.running.add(at(agents, 1).worktree.toString());
    e.settings.keepClosed = 1;
    await e.svc.sweepClosed();
    expect(await left(e, id)).toEqual(["aurora", "aurora-2", "aurora-4"]);
  });

  test("1 体で失敗しても投げず、残りを続ける", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const e = newEnv();
      const { id, agents } = await closedTask(e, 2);
      e.settings.keepClosed = 0;
      const broken = first(agents).worktree;
      e.git.fail = (c) => (c.method === "Dirtiness" && c.path.equals(broken) ? new Error("boom") : undefined);
      await e.svc.sweepClosed();
      expect(await left(e, id)).toEqual(["aurora"]);
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
    }
  });
});
