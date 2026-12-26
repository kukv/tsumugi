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
  legacySolo,
} from "./helpers.test";
import * as task from "./task";

// teamTask は aurora と warden-tf のエージェントがいるタスクを返す。
function teamTask(): { tk: task.Task; br: agent.Agent; zt: agent.Agent } {
  let tk = orchestratedTask("github.com/kukv/aurora", "github.com/kukv/warden-tf");
  for (const ref of ["aurora", "warden-tf"]) {
    tk = addPlanned(tk, tk.planSpawn(mustCheckout(tk, ref), mustBranch("feature/x"), false));
  }
  return { tk, br: agentAt(tk, 0), zt: agentAt(tk, 1) };
}

describe("TestRecipient", () => {
  test("Recipient", () => {
    const { tk, br } = teamTask();
    const o = orch(tk);

    expect(tk.recipient(o.id, mustName("aurora")).id).toEqual(br.id); // オーケストレーター → aurora
    expect(tk.recipient(br.id, mustName("lead")).id).toEqual(o.id); // aurora → lead
    expect(tk.recipient(br.id, mustName("orchestrator")).id).toEqual(o.id); // 古い宛先も受け付ける
    // エージェント同士
    expect(() => tk.recipient(br.id, mustName("warden-tf"))).toThrow(ValidationError);
    expect(() => tk.recipient(br.id, mustName("warden-tf"))).toThrow(
      "入力が正しくありません: エージェントが送れる宛先は lead だけです",
    );
    // 知らない名前
    expect(() => tk.recipient(o.id, mustName("nobody"))).toThrow(NotFoundError);
    expect(() => tk.recipient(o.id, mustName("nobody"))).toThrow("見つかりません: エージェント nobody はいません");
    // 自分宛て
    for (const n of ["lead", "orchestrator"]) {
      expect(() => tk.recipient(o.id, mustName(n))).toThrow(ValidationError);
      expect(() => tk.recipient(o.id, mustName(n))).toThrow("入力が正しくありません: 自分には送れません");
    }
    // 知らない送り手
    expect(() => tk.recipient(agent.newID(), mustName("orchestrator"))).toThrow(NotFoundError);

    const a = newAgent("tsumugi");
    const solo = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), a);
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
    // agent.ID には空の値が無いので、ソロではこのタスクにいない ID を渡す
    const solo = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), newAgent("tsumugi"));
    expect(() => solo.requireOrchestrator(agent.newID())).toThrow(ConflictError);
  });
});

describe("TestRequireSenior", () => {
  test("シニアは通し、リードは ConflictError", () => {
    const { tk, br } = teamTask();
    expect(() => tk.requireSenior(br.id)).not.toThrow();
    expect(() => tk.requireSenior(orch(tk).id)).toThrow(ConflictError);
    expect(() => tk.requireSenior(orch(tk).id)).toThrow("いまの状態ではできません: シニアだけが使えます");
  });
});

describe("TestUserCopyTo", () => {
  test("UserCopyTo", () => {
    const { tk, br } = teamTask();
    const got = tk.userCopyTo(br.id);
    expect(got.ok && got.value.id.equals(orch(tk).id)).toBe(true); // エージェント
    expect(tk.userCopyTo(orch(tk).id).ok).toBe(false); // オーケストレーター自身
    const a = newAgent("tsumugi");
    const solo = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), a);
    expect(solo.userCopyTo(a.id).ok).toBe(false); // ソロ
  });
});
