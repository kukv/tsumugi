// ソロのタスク(移す前の保存データ)をリード付きに移す。
import type * as agent from "../agent/agent";
import { ConflictError } from "../errors";
import * as model from "../model/model";
import { currentCheckouts } from "./checkout";
import type { Task } from "./task";

// ソロのタスクに lead をリードとして付けたコピーを返す。元の Task は変えない。
// checkouts は、元のエージェントの worktree から作ったものだけ。agents は元のまま(元のエージェントはリードにならず、そのまま agents に残る)。
// リードの選択は、タスクのこれから作るエージェント用のものにする(自動なら既定)。
// ソロでなければ ConflictError。
export function migrateSolo(t: Task, lead: agent.Lead): Task {
  if (t.mode !== "solo") {
    throw new ConflictError("このタスクにはもうリードがいます");
  }
  return t.with({
    checkouts: currentCheckouts(t),
    mode: "lead",
    lead: lead.withChoice(t.spawnChoice === "auto" ? model.defaultChoice : t.spawnChoice),
    agents: [...t.agents],
  });
}
