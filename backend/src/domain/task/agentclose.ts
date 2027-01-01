// 作業の終わったエージェントを閉じる決まりと、開き直す決まり。
// 閉じても worktree・ブランチ・記録は、そのエージェントのもののまま残る(inUse も worktrees も変わらない)。
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError } from "../errors";
import { requireRoom } from "./spawn";
import type { Task } from "./task";

// 名前のエージェントを返す。リードの名前(前の名前を含む)は ConflictError、居なければ NotFoundError。
export function closableNamed(t: Task, name: agent.Name): agent.Agent {
  if (agent.isLeadName(name)) throw new ConflictError(leadStays);
  const a = t.agents.find((x) => x.name.equals(name));
  if (a === undefined) throw new NotFoundError(`エージェント ${name.toString()} はいません`);
  return a;
}

// id のエージェントを閉じているかを返す。アーカイブしたタスクかリードなら ConflictError、居なければ NotFoundError。
// 閉じる前と開き直す前に呼ぶ。
export function isAgentClosed(t: Task, id: agent.ID): boolean {
  t.requireActive();
  return closable(t, id).closed;
}

// id のエージェントを、時刻 at に閉じたコピーを返す。
export function closeAgent(t: Task, id: agent.ID, at: Date): Task {
  return t.replaceAgent(closable(t, id).with({ closed: true, closedAt: at }));
}

// id のエージェントを開き直したコピーを返す。閉じていないエージェントが maxAgents 体いれば ConflictError。
export function reopenAgent(t: Task, id: agent.ID): Task {
  requireRoom(t);
  return t.replaceAgent(closable(t, id).with({ closed: false, closedAt: undefined }));
}

// id のメンバーを動かしてよいかを確かめる。アーカイブしたタスクか、閉じたエージェントなら ConflictError。
export function requireReachable(t: Task, id: agent.ID): void {
  t.requireActive();
  const a = t.agent(id);
  if (a.role === "agent" && a.closed) {
    throw new ConflictError(`エージェント ${a.name.toString()} はクローズ済みです。再開してから送信してください`);
  }
}

const leadStays = "リードはクローズできません";

function closable(t: Task, id: agent.ID): agent.Agent {
  const a = t.agent(id);
  if (a.role === "lead") throw new ConflictError(leadStays);
  return a;
}
