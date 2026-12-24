// ソロのタスクの昇格(Go の internal/domain/task/promote.go に当たる)。Task のメソッドの本体。
import type * as agent from "../agent/agent";
import { ConflictError } from "../errors";
import type { Checkout } from "./checkout";
import type { Task } from "./task";

// ソロでなければ ConflictError を投げる。
export function requireSolo(t: Task): void {
  if (!t.isSolo()) {
    throw new ConflictError("このタスクにはもうオーケストレーターがいます");
  }
}

// ソロのタスクに o をオーケストレーターとして付けたコピーを返す。元の Task は変えない。
// checkouts は、ソロのエージェントの worktree から作ったもの(先頭)と added。agents は元のまま。
// ソロでなければ ConflictError。
export function promote(t: Task, o: agent.Agent, added: readonly Checkout[]): Task {
  requireSolo(t);
  return t.with({
    checkouts: [...t.currentCheckouts(), ...added],
    mode: "orchestrated",
    orchestrator: { ok: true, value: o },
    agents: [...t.agents],
  });
}
