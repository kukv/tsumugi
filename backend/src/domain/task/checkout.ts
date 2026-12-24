// 選んだリポの置き場所(Go の internal/domain/task/checkout.go に当たる)。
import * as agent from "../agent/agent";
import type * as branch from "../branch/branch";
import { equalFold } from "../equalfold";
import { NotFoundError, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import type { Maybe } from "../maybe";
import * as repo from "../repo/repo";
import type { Task } from "./task";

// タスクを作るときに選んだリポ。base はデフォルトブランチ。
export type Pick = {
  readonly repo: repo.Path;
  readonly repoDir: fspath.Abs;
  readonly base: branch.Name;
};

// 選んだリポの置き場所。name は worktree のディレクトリ名と、1 体目のエージェント名を兼ねる。
export type Checkout = {
  readonly name: agent.Name;
  readonly repo: repo.Path;
  readonly repoDir: fspath.Abs; // 本体(repo.dir() と同じ)
  readonly worktree: fspath.Abs;
  readonly base: branch.Name; // デフォルトブランチ
};

// 選んだリポごとの置き場所 <taskDir>/<名前> を、選んだ順に決める。
// 名前はリポ名。選んだリポの中で名前がぶつかるか、名前が orchestrator のときは、ぶつかったもの全部を <親フォルダ名>-<name> にする。
// macOS のファイルシステムは大文字と小文字を区別しないので、ぶつかるかは大文字と小文字を区別せずに見る。
// 同じリポを 2 回選ぶ(大文字と小文字を区別しない)か、<親フォルダ名>-<name> にしてもぶつかるときは ValidationError。
export function planCheckouts(taskDir: fspath.Abs, picks: readonly Pick[]): readonly Checkout[] {
  return plan(taskDir, [], picks);
}

// t に足すリポの置き場所 <t.dir>/<名前> を、選んだ順に決める。
// 今あるチェックアウト(ソロならソロのエージェントのもの)は名前もディレクトリも変えない(エージェントが動いている)。
// 足すリポは <name> にし、今あるチェックアウト、ほかの足すリポ、orchestrator とぶつかるものだけを <親フォルダ名>-<name> にする。
// 今あるリポと同じリポを選ぶか、<親フォルダ名>-<name> にしてもぶつかるときは ValidationError。
export function planAdded(t: Task, picks: readonly Pick[]): readonly Checkout[] {
  return plan(t.dir, currentCheckouts(t), picks);
}

// 今あるチェックアウトを返す。ソロはソロのエージェントの worktree から作る。
export function currentCheckouts(t: Task): readonly Checkout[] {
  if (!t.isSolo()) {
    return [...t.checkouts];
  }
  return t.agents.map((a) => ({ name: a.name, repo: a.repo, repoDir: a.repoDir, worktree: a.worktree, base: a.base }));
}

// 数えるときのキー(Go の strings.ToLower)。リポ名とエージェント名は ASCII だけなので toLowerCase と同じになる。
const lower = (s: string) => s.toLowerCase();

// existing の名前を変えずに残し、picks の置き場所を決める。返すのは picks の分だけ。
function plan(taskDir: fspath.Abs, existing: readonly Checkout[], picks: readonly Pick[]): readonly Checkout[] {
  const count = new Map<string, number>();
  const inc = (k: string) => count.set(k, (count.get(k) ?? 0) + 1);
  for (const c of existing) {
    inc(lower(c.name.toString()));
  }
  picks.forEach((p, i) => {
    if (existing.some((c) => c.repo.equals(p.repo))) {
      throw new ValidationError(`このタスクにもうあるリポジトリです: ${p.repo.toString()}`);
    }
    if (picks.slice(0, i).some((q) => q.repo.equals(p.repo))) {
      throw new ValidationError(`同じリポジトリを 2 回選んでいます: ${p.repo.toString()}`);
    }
    inc(lower(p.repo.name()));
  });
  const cs: Checkout[] = [];
  for (const p of picks) {
    let raw = p.repo.name();
    if ((count.get(lower(raw)) ?? 0) > 1 || equalFold(raw, agent.orchestratorName().toString())) {
      raw = p.repo.parent() + "-" + raw;
    }
    const name = agent.newName(raw);
    const taken = (c: Checkout) => sameDir(c.name, name);
    if (existing.some(taken) || cs.some(taken)) {
      throw new ValidationError(`リポジトリの置き場所の名前 ${name.toString()} がぶつかります`);
    }
    cs.push({ name, repo: p.repo, repoDir: p.repoDir, worktree: taskDir.join(raw), base: p.base });
  }
  return cs;
}

// チェックアウトを名前(br-cluster)かリポの本体の絶対パスで引く。どちらでもなければ NotFoundError。
// パスは repo.Path の equals で比べる(大文字と小文字、末尾の / の違いは同じリポとみなす)。
export function findCheckout(t: Task, ref: string): Checkout {
  let found = t.checkouts.find((c) => c.name.toString() === ref);
  if (found === undefined) {
    const p = pathOf(ref);
    if (p.ok) {
      found = t.checkouts.find((c) => c.repo.equals(p.value));
    }
  }
  if (found === undefined) {
    throw new NotFoundError(`このタスクのリポではありません: ${ref}`);
  }
  return found;
}

// ref がリポのパスとして読めれば返す(Go の repo.NewPath が err == nil のとき)。
function pathOf(ref: string): Maybe<repo.Path> {
  try {
    return { ok: true, value: repo.newPath(ref) };
  } catch (e) {
    if (e instanceof ValidationError) return { ok: false };
    throw e;
  }
}

// 2 つの名前が同じディレクトリになるか(大文字と小文字を区別しない)を返す。
export function sameDir(a: agent.Name, b: agent.Name): boolean {
  return equalFold(a.toString(), b.toString());
}

// c の worktree をどれかのエージェントが使っているかを返す。
export function inUse(t: Task, c: Checkout): boolean {
  return t.agents.some((a) => a.worktree.equals(c.worktree));
}
