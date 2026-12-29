// 動作を確かめるために起動する worktree の決め方。
import * as agent from "../agent/agent";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import * as repo from "../repo/repo";
import type { Task } from "./task";

export type LaunchTarget = {
  readonly name: string;
  readonly dir: fspath.Abs;
  readonly repo: repo.Path;
};

// caller が起動できる worktree を返す。エージェントは担当の worktree だけ。
// リードは、エージェントのものも含めてタスクのどれでもよい(利用者は、エージェントの作った物もリードに起動を頼むため)。
export function launchTargets(t: Task, caller: agent.ID): readonly LaunchTarget[] {
  const all = t.worktrees().map((w) => ({
    name: w.name.toString(),
    dir: w.dir,
    repo: repo.newPath(w.repoDir.toString()),
  }));
  const a = t.agent(caller);
  return a.role === "lead" ? all : all.filter((w) => w.dir.equals(a.worktree));
}

// caller が名前で指した worktree を返す。エージェントは名前を省ける。
export function launchTarget(t: Task, caller: agent.ID, name: agent.Name | undefined): LaunchTarget {
  t.requireActive();
  const targets = launchTargets(t, caller);
  if (name === undefined) {
    if (t.isLead(caller)) throw new ValidationError("起動する worktree の名前を渡してください");
    const [own] = targets;
    if (own === undefined) throw new NotFoundError("担当の worktree がありません");
    return own;
  }
  const found = targets.find((w) => w.name === name.toString());
  if (found !== undefined) return found;
  if (!t.isLead(caller)) throw new ConflictError("担当の worktree だけを起動できます");
  throw new NotFoundError(`worktree ${name.toString()} はこのタスクにありません`);
}
