// エージェントを増やす計画。
import * as agent from "../agent/agent";
import type * as branch from "../branch/branch";
import { ConflictError } from "../errors";
import type * as fspath from "../fspath/fspath";
import { resolveBranch } from "./branch";
import { type Checkout, inUse, sameDir } from "./checkout";
import type { Task } from "./task";

// 1 タスクのエージェントの上限。リードと、閉じたエージェントは数えない。
export const maxAgents = 10;

// エージェントを 1 体増やす計画。newWorktree が true なら、worktree と branch を新しく作る。
export type SpawnPlan = {
  readonly name: agent.Name;
  readonly checkout: Checkout;
  readonly worktree: fspath.Abs;
  readonly branch: branch.Name;
  readonly newWorktree: boolean;
};

// c のリポにエージェントを 1 体増やす計画を返す。
// b は resolveBranch を通したブランチ名。c をまだ誰も使っておらず、渡してよい状態なら(reusable)、c の worktree とブランチ b を使う。
// リードが触ったか、コミットが古くて渡せないときは、使われていなくても渡さない。
// 渡さないときは、空いている最小の i ≥ 2 で、名前 <c.name>-<i>、worktree <タスク>/<c.name>-<i>、ブランチ <b>-<i> を新しく作る。
// taken は、worktree の置き場かブランチがもう使われていて選べない名前。
// ソロのタスクと、閉じていないエージェントが maxAgents 体いるときは ConflictError。
export function planSpawn(
  t: Task,
  c: Checkout,
  b: branch.Name,
  reusable: boolean,
  taken: readonly agent.Name[] = [],
): SpawnPlan {
  if (t.mode !== "lead") {
    throw new ConflictError("ソロのタスクにはエージェントを増やせません");
  }
  requireRoom(t);
  if (!inUse(t, c) && reusable) {
    return { name: c.name, checkout: c, worktree: c.worktree, branch: b, newWorktree: false };
  }
  for (let i = 2; ; i++) {
    const name = agent.newName(`${c.name.toString()}-${i}`);
    // 名前は worktree のディレクトリ名も兼ねるので、チェックアウトの名前も避ける
    if (memberNamed(t, name) || [...t.checkouts.map((o) => o.name), ...taken].some((n) => sameDir(n, name))) {
      continue;
    }
    const br = b.suffixed(i);
    return { name, checkout: c, worktree: t.dir.join(name.toString()), branch: br, newWorktree: true };
  }
}

// 作る前に分かる理由で断り、使うブランチ名を返す(git に触れずに決められるものだけ)。
// ブランチ名は resolveBranch の決まりで決め、アーカイブしたタスクか、閉じていないエージェントが maxAgents 体いれば ConflictError。
// ws_spawn がリポを足す前と、spawn の中で同じものを呼ぶ。
export function requireSpawnable(t: Task, proposed: branch.Name | undefined): branch.Name {
  t.requireActive();
  const name = resolveBranch(t, proposed);
  requireRoom(t);
  return name;
}

// エージェントを足したコピーを返す。上限を超えるか、名前がほかのメンバーとぶつかれば ConflictError。
export function addAgent(t: Task, a: agent.Agent): Task {
  requireRoom(t);
  if (memberNamed(t, a.name)) {
    throw new ConflictError(`エージェントの名前 ${a.name.toString()} はもう使われています`);
  }
  return t.with({ agents: [...t.agents, a] });
}

// 閉じていないエージェントが maxAgents 体いれば ConflictError。
export function requireRoom(t: Task): void {
  if (t.agents.filter((a) => !a.closed).length >= maxAgents) {
    throw new ConflictError(`エージェントは ${maxAgents} 体までです。終わったエージェントをクローズすると空きます`);
  }
}

// name がメンバーの名前とぶつかるか(大文字と小文字を区別しない)を返す。
function memberNamed(t: Task, name: agent.Name): boolean {
  return t.members().some((a) => sameDir(a.name, name));
}
