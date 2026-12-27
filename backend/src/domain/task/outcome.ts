// 成果(差分と PR)を出す worktree。Task のメソッドの本体。
import * as agent from "../agent/agent";
import type * as branch from "../branch/branch";
import { ConflictError, NotFoundError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { sameDir } from "./checkout";
import type { Task } from "./task";

// owner(エージェントかリード)が作業する worktree。name は worktree の名前で、エージェントではエージェント名と同じ。
// branch は、まだ切っていなければ空の値。
export type OwnedWorktree = {
  readonly owner: agent.Agent;
  readonly name: agent.Name;
  readonly repoDir: fspath.Abs;
  readonly worktree: fspath.Abs;
  readonly branch: branch.Name;
  readonly base: branch.Name;
};

// ブランチを切った worktree を返す。リードの worktree を checkouts の順に、続けてエージェントの worktree を agents の順に並べる。
export function branchedWorktrees(t: Task): readonly OwnedWorktree[] {
  return t.members().flatMap((a) => ownedBy(t, a).filter((w) => !w.branch.isZero()));
}

// id が作業する、名前が name の worktree を返す。無ければ NotFoundError、まだブランチが無ければ ConflictError。
export function branchedWorktree(t: Task, id: agent.ID, name: agent.Name): OwnedWorktree {
  const w = ownedBy(t, t.agent(id)).find((o) => sameDir(o.name, name));
  if (w === undefined) {
    throw new NotFoundError(`worktree ${name.toString()}`);
  }
  if (w.branch.isZero()) {
    throw new ConflictError("まだブランチがありません");
  }
  return w;
}

// a が作業する worktree。リードは、どのエージェントも使っていないチェックアウトの全部。
function ownedBy(t: Task, a: agent.Agent): readonly OwnedWorktree[] {
  const own = agent.isLead(a.role) ? t.leadCheckouts() : [a];
  return own.map(({ name, repoDir, worktree, branch: b, base }) => ({
    owner: a,
    name,
    repoDir,
    worktree,
    branch: b,
    base,
  }));
}
