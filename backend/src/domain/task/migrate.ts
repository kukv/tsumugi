// ソロのタスク(移す前の保存データ)をリード付きに移す。Task のメソッドの本体。
import type * as agent from "../agent/agent";
import { ConflictError } from "../errors";
import type { Task } from "./task";

// ソロのタスクに lead をリードとして付けたコピーを返す。元の Task は変えない。
// checkouts は、元のエージェントの worktree から作ったものだけ。agents は元のまま(元のエージェントはリードにならず、そのまま agents に残る)。
// ソロでなければ ConflictError。
export function migrateSolo(t: Task, lead: agent.Agent): Task {
  if (!t.isSolo()) {
    throw new ConflictError("このタスクにはもうリードがいます");
  }
  return t.with({
    checkouts: t.currentCheckouts(),
    mode: "lead",
    lead: { ok: true, value: lead },
    agents: [...t.agents],
  });
}
