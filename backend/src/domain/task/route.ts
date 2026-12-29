// エージェントの間の宛先。
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { requireReachable } from "./agentclose";
import type { Task } from "./task";

// caller がこのタスクのリードでなければ ConflictError を投げる。
export function requireLead(t: Task, caller: agent.ID): void {
  if (!t.isLead(caller)) {
    throw new ConflictError("リードだけが使えます");
  }
}

// requireAgent は caller がリードでない(エージェントである)ことを確かめる。リードなら ConflictError。
export function requireAgent(t: Task, caller: agent.ID): void {
  if (t.isLead(caller)) {
    throw new ConflictError("エージェントだけが使えます");
  }
}

// from が to に送るときの宛先を返す。
// 閉じたエージェントには送れない(ConflictError)。
// エージェントが送れる宛先は lead だけ(前の名前 orchestrator も受け付ける)。リードはエージェントの名前で送る。
export function recipient(t: Task, from: agent.ID, to: agent.Name): agent.Member {
  // オーケストレートされたタスクかに加えて、リードを持っているかも見る
  const o = t.leadIfAny();
  if (o === undefined) {
    throw new ConflictError("ソロのタスクには送り先がありません");
  }
  const sender = t.agent(from);
  const toLead = agent.isLeadName(to);
  if (!t.isLead(sender.id)) {
    if (!toLead) {
      throw new ValidationError("エージェントが送れる宛先は lead だけです");
    }
    return o;
  }
  if (toLead) {
    throw new ValidationError("自分には送れません");
  }
  const a = t.agents.find((x) => x.name.equals(to));
  if (a === undefined) {
    throw new NotFoundError(`エージェント ${to.toString()} はいません`);
  }
  requireReachable(t, a.id);
  return a;
}

// 利用者が id のエージェントに送ったことを知らせる先を返す。
// リードのいるタスクのエージェントなら、リード。それ以外は undefined。
export function userCopyTo(t: Task, id: agent.ID): agent.Lead | undefined {
  const o = t.leadIfAny();
  if (o === undefined || t.index(id) < 0) {
    return undefined;
  }
  return o;
}
