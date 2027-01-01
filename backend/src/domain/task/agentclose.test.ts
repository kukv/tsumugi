import { describe, expect, test } from "bun:test";
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError } from "../errors";
import { addPlanned, agentAt, leadOf, leadTask, mustBranch, mustCheckout, mustName, newAgent } from "./helpers.test";
import * as task from "./task";

// 上限までエージェントのいるタスク。
function fullTask(): task.Task {
  let tk = leadTask("github.com/kukv/aurora");
  for (let i = 0; i < task.maxAgents; i++) tk = task.addAgent(tk, newAgent(`a${i}`));
  return tk;
}

describe("閉じたエージェント", () => {
  test("上限に数えず、枠が埋まったら開き直せない", () => {
    const full = fullTask();
    const { id } = agentAt(full, 0);
    const closed = task.closeAgent(full, id, new Date("2027-01-02T03:04:05.000Z"));
    const refilled = task.addAgent(closed, newAgent("next"));
    expect(() => task.reopenAgent(refilled, id)).toThrow(ConflictError);
    expect(task.isAgentClosed(task.reopenAgent(closed, id), id)).toBe(false);
  });

  test("worktree は渡したままで、次のエージェントには新しい worktree を作る", () => {
    let tk = leadTask("github.com/kukv/aurora");
    const c = mustCheckout(tk, "aurora");
    tk = addPlanned(tk, task.planSpawn(tk, c, mustBranch("feature/x"), false));
    const closed = task.closeAgent(tk, agentAt(tk, 0).id, new Date("2027-01-02T03:04:05.000Z"));
    expect(task.leadCheckouts(closed)).toEqual([]);
    expect(closed.worktrees()).toEqual(tk.worktrees());
    const next = task.planSpawn(closed, c, mustBranch("feature/x"), false);
    expect([next.name.toString(), next.newWorktree]).toEqual(["aurora-2", true]);
  });

  test("送り先にも承認の相手にもできず、開き直すと戻る", () => {
    const tk = task.addAgent(leadTask("github.com/kukv/aurora"), newAgent("aurora"));
    const a = agentAt(tk, 0);
    const closed = task.closeAgent(tk, a.id, new Date("2027-01-02T03:04:05.000Z"));
    const refused = "いまの状態ではできません: エージェント aurora はクローズ済みです。再開してから送信してください";
    expect(() => task.recipient(closed, leadOf(tk).id, a.name)).toThrow(refused);
    expect(() => task.requireReachable(closed, a.id)).toThrow(refused);
    expect(() => closed.approve(a.name)).toThrow(refused);
    expect(() => task.requireReachable(closed, leadOf(tk).id)).not.toThrow();
    expect(task.reopenAgent(closed, a.id)).toEqual(tk);
  });

  test("リード、いないエージェント、アーカイブしたタスクは断る", () => {
    const tk = task.addAgent(leadTask("github.com/kukv/aurora"), newAgent("aurora"));
    const leadStays = "いまの状態ではできません: リードはクローズできません";
    expect(() => task.closeAgent(tk, leadOf(tk).id, new Date("2027-01-02T03:04:05.000Z"))).toThrow(leadStays);
    expect(() => task.closableNamed(tk, agent.leadName())).toThrow(leadStays);
    expect(() => task.closableNamed(tk, mustName("nope"))).toThrow(NotFoundError);
    expect(() => task.isAgentClosed(tk.archive(), agentAt(tk, 0).id)).toThrow(ConflictError);
  });
});
