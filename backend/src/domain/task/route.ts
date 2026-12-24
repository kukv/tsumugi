// エージェントの間の宛先(Go の internal/domain/task/route.go に当たる)。Task のメソッドの本体。
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import type { Maybe } from "../maybe";
import type { Task } from "./task";

// caller がこのタスクのオーケストレーターでなければ ConflictError を投げる。
export function requireOrchestrator(t: Task, caller: agent.ID): void {
  if (!t.isOrchestrator(caller)) {
    throw new ConflictError("オーケストレーターだけが使えます");
  }
}

// from が to に送るときの宛先を返す。
// エージェントが送れる宛先は orchestrator だけ。オーケストレーターはエージェントの名前で送る。
export function recipient(t: Task, from: agent.ID, to: agent.Name): agent.Agent {
  // Go は IsOrchestrated() だけを見る。TS ではオーケストレーターを持っているかも合わせて見る
  const o = t.orchestratorIfAny();
  if (!o.ok) {
    throw new ConflictError("ソロのタスクには送り先がありません");
  }
  const sender = t.agent(from);
  const toOrchestrator = to.equals(agent.orchestratorName());
  if (!t.isOrchestrator(sender.id)) {
    if (!toOrchestrator) {
      throw new ValidationError("エージェントが送れる宛先は orchestrator だけです");
    }
    return o.value;
  }
  if (toOrchestrator) {
    throw new ValidationError("自分には送れません");
  }
  const a = t.agents.find((x) => x.name.equals(to));
  if (a === undefined) {
    throw new NotFoundError(`エージェント ${to.toString()} はいません`);
  }
  return a;
}

// 利用者が id のエージェントに送ったことを知らせる先を返す。
// オーケストレーターのいるタスクのエージェントなら、オーケストレーター。それ以外は ok が false。
export function userCopyTo(t: Task, id: agent.ID): Maybe<agent.Agent> {
  const o = t.orchestratorIfAny();
  if (!o.ok || t.index(id) < 0) {
    return { ok: false };
  }
  return o;
}
