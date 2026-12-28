// 成果(差分と PR)を出す worktree。
import * as agent from "../agent/agent";
import type * as branch from "../branch/branch";
import { ConflictError, NotFoundError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { leadCheckouts, sameDir } from "./checkout";
import type { Task } from "./task";

// owner(エージェントかリード)が作業する worktree。name は worktree の名前で、エージェントではエージェント名と同じ。
export type OwnedWorktree = {
  readonly owner: agent.Member;
  readonly name: agent.Name;
  readonly repoDir: fspath.Abs;
  readonly worktree: fspath.Abs;
  readonly branch: branch.Name;
  readonly base: branch.Name;
};

type Owned = Omit<OwnedWorktree, "branch"> & { readonly branch: branch.Name | undefined };

// ブランチを切った worktree を返す。リードの worktree を checkouts の順に、続けてエージェントの worktree を agents の順に並べる。
export function branchedWorktrees(t: Task): readonly OwnedWorktree[] {
  return t.members().flatMap((a) => ownedBy(t, a).filter(isBranched));
}

// id が作業する、名前が name の worktree を返す。無ければ NotFoundError、まだブランチが無ければ ConflictError。
export function branchedWorktree(t: Task, id: agent.ID, name: agent.Name): OwnedWorktree {
  const w = ownedBy(t, t.agent(id)).find((o) => sameDir(o.name, name));
  if (w === undefined) {
    throw new NotFoundError(`worktree ${name.toString()}`);
  }
  if (!isBranched(w)) {
    throw new ConflictError("まだブランチがありません");
  }
  return w;
}

function isBranched(w: Owned): w is OwnedWorktree {
  return w.branch !== undefined;
}

// a が作業する worktree。リードは、どのエージェントも使っていないチェックアウトの全部。
function ownedBy(t: Task, a: agent.Member): readonly Owned[] {
  const own = a.role === "lead" ? leadCheckouts(t) : [a];
  return own.map(({ name, repoDir, worktree, branch: b, base }) => ({
    owner: a,
    name,
    repoDir,
    worktree,
    branch: b,
    base,
  }));
}
