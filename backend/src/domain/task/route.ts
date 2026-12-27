// エージェントの間の宛先。Task のメソッドの本体。
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import type { Maybe } from "../maybe";
import type { Task } from "./task";

// caller がこのタスクのオーケストレーターでなければ ConflictError を投げる。
export function requireLead(t: Task, caller: agent.ID): void {
  if (!t.isLead(caller)) {
    throw new ConflictError("オーケストレーターだけが使えます");
  }
}

// requireAgent は caller がリードでない(シニアである)ことを確かめる。リードなら ConflictError。
export function requireAgent(t: Task, caller: agent.ID): void {
  if (t.isLead(caller)) {
    throw new ConflictError("シニアだけが使えます");
  }
}

// from が to に送るときの宛先を返す。
// エージェントが送れる宛先は lead だけ(前の名前 orchestrator も受け付ける)。リードはエージェントの名前で送る。
export function recipient(t: Task, from: agent.ID, to: agent.Name): agent.Agent {
  // オーケストレートされたタスクかに加えて、オーケストレーターを持っているかも見る
  const o = t.leadIfAny();
  if (!o.ok) {
    throw new ConflictError("ソロのタスクには送り先がありません");
  }
  const sender = t.agent(from);
  const toLead = agent.isLeadName(to);
  if (!t.isLead(sender.id)) {
    if (!toLead) {
      throw new ValidationError("エージェントが送れる宛先は lead だけです");
    }
    return o.value;
  }
  if (toLead) {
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
  const o = t.leadIfAny();
  if (!o.ok || t.index(id) < 0) {
    return { ok: false };
  }
  return o;
}
