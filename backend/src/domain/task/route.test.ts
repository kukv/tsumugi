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
  leadOf,
  leadTask,
  legacySolo,
} from "./helpers.test";
import * as task from "./task";

// teamTask は aurora と warden-tf のエージェントがいるタスクを返す。
function teamTask(): { tk: task.Task; br: agent.Agent; zt: agent.Agent } {
  let tk = leadTask("github.com/kukv/aurora", "github.com/kukv/warden-tf");
  for (const ref of ["aurora", "warden-tf"]) {
    tk = addPlanned(tk, task.planSpawn(tk, mustCheckout(tk, ref), mustBranch("feature/x"), false));
  }
  return { tk, br: agentAt(tk, 0), zt: agentAt(tk, 1) };
}

describe("TestRecipient", () => {
  test("Recipient", () => {
    const { tk, br } = teamTask();
    const o = leadOf(tk);

    expect(task.recipient(tk, o.id, mustName("aurora")).id).toEqual(br.id); // リード → aurora
    expect(task.recipient(tk, br.id, mustName("lead")).id).toEqual(o.id); // aurora → lead
    expect(task.recipient(tk, br.id, mustName("orchestrator")).id).toEqual(o.id); // 古い宛先も受け付ける
    // エージェント同士
    expect(() => task.recipient(tk, br.id, mustName("warden-tf"))).toThrow(ValidationError);
    expect(() => task.recipient(tk, br.id, mustName("warden-tf"))).toThrow(
      "入力が正しくありません: エージェントが送れる宛先は lead だけです",
    );
    // 知らない名前
    expect(() => task.recipient(tk, o.id, mustName("nobody"))).toThrow(NotFoundError);
    expect(() => task.recipient(tk, o.id, mustName("nobody"))).toThrow(
      "見つかりません: エージェント nobody はいません",
    );
    // 自分宛て
    for (const n of ["lead", "orchestrator"]) {
      expect(() => task.recipient(tk, o.id, mustName(n))).toThrow(ValidationError);
      expect(() => task.recipient(tk, o.id, mustName(n))).toThrow("入力が正しくありません: 自分には送れません");
    }
    // 知らない送り手
    expect(() => task.recipient(tk, agent.newID(), mustName("orchestrator"))).toThrow(NotFoundError);

    const a = newAgent("tsumugi");
    const solo = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), a);
    expect(() => task.recipient(solo, a.id, mustName("orchestrator"))).toThrow(ConflictError);
    expect(() => task.recipient(solo, a.id, mustName("orchestrator"))).toThrow(
      "いまの状態ではできません: ソロのタスクには送り先がありません",
    );
  });
});

describe("TestRequireLead", () => {
  test("RequireLead", () => {
    const { tk, br } = teamTask();
    expect(() => task.requireLead(tk, leadOf(tk).id)).not.toThrow();
    expect(() => task.requireLead(tk, br.id)).toThrow(ConflictError);
    expect(() => task.requireLead(tk, br.id)).toThrow("いまの状態ではできません: リードだけが使えます");
    // agent.ID には空の値が無いので、ソロではこのタスクにいない ID を渡す
    const solo = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), newAgent("tsumugi"));
    expect(() => task.requireLead(solo, agent.newID())).toThrow(ConflictError);
  });
});

describe("TestRequireAgent", () => {
  test("エージェントは通し、リードは ConflictError", () => {
    const { tk, br } = teamTask();
    expect(() => task.requireAgent(tk, br.id)).not.toThrow();
    expect(() => task.requireAgent(tk, leadOf(tk).id)).toThrow(ConflictError);
    expect(() => task.requireAgent(tk, leadOf(tk).id)).toThrow("いまの状態ではできません: エージェントだけが使えます");
  });
});

describe("TestUserCopyTo", () => {
  test("UserCopyTo", () => {
    const { tk, br } = teamTask();
    const got = task.userCopyTo(tk, br.id);
    expect(got !== undefined && got.id.equals(leadOf(tk).id)).toBe(true); // エージェント
    expect(task.userCopyTo(tk, leadOf(tk).id)).toBeUndefined(); // リード自身
    const a = newAgent("tsumugi");
    const solo = legacySolo(task.newID(), newWorkspace(), mustTaskName("x"), a);
    expect(task.userCopyTo(solo, a.id)).toBeUndefined(); // ソロ
  });
});
