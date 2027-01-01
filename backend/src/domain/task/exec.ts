// サンドボックスの外でコマンドを動かす場所の決め方。
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { leadCheckouts } from "./checkout";
import type { Task } from "./task";

// caller がコマンドを動かす場所を返す。エージェントは担当の worktree だけ。
// リードは、name を省けばタスクのディレクトリ(ふだんのシェルと同じ場所)、渡せば自分の worktree だけ。
export function execDir(t: Task, caller: agent.ID, name: agent.Name | undefined): fspath.Abs {
  t.requireActive();
  const a = t.agent(caller);
  if (a.role === "agent") return a.worktree;
  if (name === undefined) return t.dir;
  const own = leadCheckouts(t).find((c) => c.name.toString() === name.toString());
  if (own !== undefined) return own.worktree;
  if (t.worktrees().some((w) => w.name.toString() === name.toString())) {
    throw new ConflictError(`${name.toString()} はエージェントの worktree なので、実行できません`);
  }
  throw new NotFoundError(`worktree ${name.toString()} はこのタスクにありません`);
}
