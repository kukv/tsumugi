// 閉じたエージェントを消す決まり。
import type * as agent from "../agent/agent";
import { ConflictError } from "../errors";
import type { Dirtiness, Task } from "./task";

// 閉じたエージェントを、閉じた順(古いものが先)に返す。時刻の無いものは、時刻を残さない前の版で閉じたので先にする。
export function closedAgents(t: Task): readonly agent.Agent[] {
  const time = (a: agent.Agent) => a.closedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  return t.agents.filter((a) => a.closed).toSorted((a, b) => (time(a) === time(b) ? 0 : time(a) < time(b) ? -1 : 1));
}

// 閉じたエージェントを新しい順に keep 体残したとき、はみ出すものを古い順に返す。アーカイブしたタスクでは空。
// 消せないものがはみ出していても、代わりに新しいものを入れない(閉じたばかりのものを消さないため)。
export function overflowing(t: Task, keep: number): readonly agent.Agent[] {
  if (t.archived) return [];
  const closed = closedAgents(t);
  return closed.slice(0, Math.max(0, closed.length - keep));
}

// id の閉じたエージェントを除いたコピーを返す。閉じていなければ ConflictError。
// 使っていたチェックアウトも外す(worktree を消すため。リポがまた要るときは足し直す)。
// 名前は使い回さないよう覚えておく(名前とブランチの番号は対なので、残したブランチや push 済みのブランチとぶつかる)。
export function removeAgent(t: Task, id: agent.ID): Task {
  const a = t.agent(id);
  if (a.role === "lead" || !a.closed) {
    throw new ConflictError("クローズしていないエージェントは削除できません");
  }
  return t.with({
    agents: t.agents.filter((x) => !x.id.equals(id)),
    checkouts: t.checkouts.filter((c) => !c.worktree.equals(a.worktree)),
    retired: [...t.retired, a.name],
  });
}

// 消す前に調べた、エージェントの worktree に残る変更。
export type Remains = {
  readonly agent: agent.Agent;
  readonly dirtiness: Dirtiness;
  // HEAD のコミットのうち、エージェントのブランチにも origin にも無いものの数。worktree を消すと失われる。
  readonly stray: number;
};

// 何も失わずに worktree を消せるかを返す。未 push のコミットは、ローカルのブランチに残るので妨げない。
export function isDisposable({ dirtiness, stray }: Remains): boolean {
  return dirtiness.uncommitted.length === 0 && !dirtiness.submodules && stray === 0;
}
