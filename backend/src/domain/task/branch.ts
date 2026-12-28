// タスクのブランチ。
import type * as agent from "../agent/agent";
import type * as branch from "../branch/branch";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { inUse, sameDir } from "./checkout";
import type { Task } from "./task";

// proposed(渡していなければ undefined)から、このタスクで使うブランチ名を返す。
// まだ決まっていなければ proposed に決め、渡していなければ ValidationError。
// 決まっていれば proposed は省けて、違う名前なら ConflictError。
export function resolveBranch(t: Task, proposed: branch.Name | undefined): branch.Name {
  if (t.branch === undefined) {
    if (proposed === undefined) {
      throw new ValidationError("ブランチ名を決めて渡してください");
    }
    return proposed;
  }
  if (proposed !== undefined && !proposed.equals(t.branch)) {
    throw new ConflictError(`このタスクのブランチ名は ${t.branch.toString()} に決まっています`);
  }
  return t.branch;
}

// ブランチ名がまだ決まっていないときだけ b にしたコピーを返す。
export function withBranch(t: Task, b: branch.Name): Task {
  if (t.branch === undefined) {
    return t.with({ branch: b });
  }
  return t;
}

// id がブランチを切れるエージェントなら返す。
// リードと、もうブランチのあるエージェントは ConflictError。知らない ID は NotFoundError。
export function unbranched(t: Task, id: agent.ID): agent.Agent {
  const a = t.agent(id);
  if (a.role === "lead") {
    throw new ConflictError("リードはブランチを作成できません");
  }
  if (a.branch !== undefined) {
    throw new ConflictError(`もうブランチ ${a.branch.toString()} にいます。このまま作業してください`);
  }
  return a;
}

// ブランチの無いエージェント id に b を持たせ、タスクの名前もまだなら b に決めたコピーを返す。元の Task は変えない。
// id がブランチを切れなければ unbranched のエラーを投げる。
export function giveBranch(t: Task, id: agent.ID, b: branch.Name): Task {
  const given = unbranched(t, id).with({ branch: b });
  return withBranch(t, b).replaceAgent(given);
}

// 名前が name のチェックアウトに b を持たせたコピーを返す。元の Task は変えない。
// そのチェックアウトが無ければ NotFoundError。エージェントが使っているか、もうブランチがあれば ConflictError。
export function giveCheckoutBranch(t: Task, name: agent.Name, b: branch.Name): Task {
  const i = t.checkouts.findIndex((c) => sameDir(c.name, name));
  const c = t.checkouts[i];
  if (c === undefined) {
    throw new NotFoundError(`このタスクのリポジトリではありません: ${name.toString()}`);
  }
  if (inUse(t, c)) {
    throw new ConflictError(`${c.name.toString()} はエージェントが使っているので、ブランチを持たせられません`);
  }
  if (c.branch !== undefined) {
    throw new ConflictError(`もうブランチ ${c.branch.toString()} にいます。このまま作業してください`);
  }
  return t.with({ checkouts: t.checkouts.with(i, { ...c, branch: b }) });
}

// エージェントとチェックアウトの本体を、重ねずに出てきた順で返す。
export function repoDirs(t: Task): readonly fspath.Abs[] {
  const dirs: fspath.Abs[] = [];
  const add = (d: fspath.Abs) => {
    if (!dirs.some((x) => x.equals(d))) {
      dirs.push(d);
    }
  };
  for (const a of t.agents) add(a.repoDir);
  for (const c of t.checkouts) add(c.repoDir);
  return dirs;
}
