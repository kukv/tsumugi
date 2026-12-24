// タスクのブランチ(Go の internal/domain/task/branch.go に当たる)。Task のメソッドの本体。
import * as agent from "../agent/agent";
import type * as branch from "../branch/branch";
import { ConflictError, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import type { Task } from "./task";

// proposed(渡していなければ空の値)から、このタスクで使うブランチ名を返す。
// まだ決まっていなければ proposed に決め、渡していなければ ValidationError。
// 決まっていれば proposed は省けて、違う名前なら ConflictError。
export function resolveBranch(t: Task, proposed: branch.Name): branch.Name {
  if (t.branch.isZero()) {
    if (proposed.isZero()) {
      throw new ValidationError("ブランチ名を決めて渡してください");
    }
    return proposed;
  }
  if (!proposed.isZero() && !proposed.equals(t.branch)) {
    throw new ConflictError(`このタスクのブランチ名は ${t.branch.toString()} に決まっています`);
  }
  return t.branch;
}

// ブランチ名がまだ決まっていないときだけ b にしたコピーを返す。
export function withBranch(t: Task, b: branch.Name): Task {
  if (t.branch.isZero()) {
    return t.with({ branch: b });
  }
  return t;
}

// id がブランチを切れるエージェントなら返す。
// オーケストレーターと、もうブランチのあるエージェントは ConflictError。知らない ID は NotFoundError。
export function unbranched(t: Task, id: agent.ID): agent.Agent {
  if (t.isOrchestrator(id)) {
    throw new ConflictError("オーケストレーターはブランチを切れません");
  }
  const a = t.agent(id);
  if (!a.branch.isZero()) {
    throw new ConflictError(`もうブランチ ${a.branch.toString()} にいます。このまま作業してください`);
  }
  return a;
}

// ブランチの無いエージェント id に b を持たせ、タスクの名前もまだなら b に決めたコピーを返す。元の Task は変えない。
// id がブランチを切れなければ unbranched のエラーを投げる。
export function giveBranch(t: Task, id: agent.ID, b: branch.Name): Task {
  const a = unbranched(t, id);
  const s = a.session();
  const given = new agent.Agent({
    id: a.id,
    role: a.role,
    name: a.name,
    repo: a.repo,
    repoDir: a.repoDir,
    worktree: a.worktree,
    branch: b,
    base: a.base,
    session: s.ok ? s.value : agent.zeroSessionID,
  });
  return withBranch(t, b).replaceAgent(given);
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
