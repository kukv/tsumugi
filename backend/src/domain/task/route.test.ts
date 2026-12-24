import { describe, expect, test } from "bun:test";
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import {
  addPlanned,
  agentAt,
  mustBranch,
  mustCheckout,
  mustName,
  mustTaskName,
  newAgent,
  newWorkspace,
  orch,
  orchestratedTask,
} from "./helpers.test";
import * as task from "./task";

// teamTask は br-cluster と zitadel-tf のエージェントがいるタスクを返す。
function teamTask(): { tk: task.Task; br: agent.Agent; zt: agent.Agent } {
  let tk = orchestratedTask("github.com/kukv/br-cluster", "github.com/kukv/zitadel-tf");
  for (const ref of ["br-cluster", "zitadel-tf"]) {
    tk = addPlanned(tk, tk.planSpawn(mustCheckout(tk, ref), mustBranch("feature/x")));
  }
  return { tk, br: agentAt(tk, 0), zt: agentAt(tk, 1) };
}

describe("TestRecipient", () => {
  test("Recipient", () => {
    const { tk, br } = teamTask();
    const o = orch(tk);

    expect(tk.recipient(o.id, mustName("br-cluster")).id).toEqual(br.id); // オーケストレーター → br-cluster
    expect(tk.recipient(br.id, mustName("orchestrator")).id).toEqual(o.id); // br-cluster → orchestrator
    // エージェント同士
    expect(() => tk.recipient(br.id, mustName("zitadel-tf"))).toThrow(ValidationError);
    expect(() => tk.recipient(br.id, mustName("zitadel-tf"))).toThrow(
      "入力が正しくありません: エージェントが送れる宛先は orchestrator だけです",
    );
    // 知らない名前
    expect(() => tk.recipient(o.id, mustName("nobody"))).toThrow(NotFoundError);
    expect(() => tk.recipient(o.id, mustName("nobody"))).toThrow("見つかりません: エージェント nobody はいません");
    // 自分宛て
    expect(() => tk.recipient(o.id, mustName("orchestrator"))).toThrow(ValidationError);
    expect(() => tk.recipient(o.id, mustName("orchestrator"))).toThrow("入力が正しくありません: 自分には送れません");
    // 知らない送り手
    expect(() => tk.recipient(agent.newID(), mustName("orchestrator"))).toThrow(NotFoundError);

    const a = newAgent("tsumugi");
    const solo = task.createSolo(task.newID(), newWorkspace(), mustTaskName("x"), a);
    expect(() => solo.recipient(a.id, mustName("orchestrator"))).toThrow(ConflictError);
    expect(() => solo.recipient(a.id, mustName("orchestrator"))).toThrow(
      "いまの状態ではできません: ソロのタスクには送り先がありません",
    );
  });
});

describe("TestRequireOrchestrator", () => {
  test("RequireOrchestrator", () => {
    const { tk, br } = teamTask();
    expect(() => tk.requireOrchestrator(orch(tk).id)).not.toThrow();
    expect(() => tk.requireOrchestrator(br.id)).toThrow(ConflictError);
    expect(() => tk.requireOrchestrator(br.id)).toThrow("いまの状態ではできません: オーケストレーターだけが使えます");
    // Go はソロでゼロの ID を渡す。TS には agent.ID の空の値が無いので、このタスクにいない ID を渡す
    const solo = task.createSolo(task.newID(), newWorkspace(), mustTaskName("x"), newAgent("tsumugi"));
    expect(() => solo.requireOrchestrator(agent.newID())).toThrow(ConflictError);
  });
});

describe("TestUserCopyTo", () => {
  test("UserCopyTo", () => {
    const { tk, br } = teamTask();
    const got = tk.userCopyTo(br.id);
    expect(got.ok && got.value.id.equals(orch(tk).id)).toBe(true); // エージェント
    expect(tk.userCopyTo(orch(tk).id).ok).toBe(false); // オーケストレーター自身
    const a = newAgent("tsumugi");
    const solo = task.createSolo(task.newID(), newWorkspace(), mustTaskName("x"), a);
    expect(solo.userCopyTo(a.id).ok).toBe(false); // ソロ
  });
});
