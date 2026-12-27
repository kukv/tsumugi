// 選んだリポの置き場所。
import * as agent from "../agent/agent";
import * as branch from "../branch/branch";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import type * as fspath from "../fspath/fspath";
import type { Maybe } from "../maybe";
import * as repo from "../repo/repo";
import { equalFold, toLower } from "../strings";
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
  // リードが切ったブランチ。ゼロ値なら detached。エージェントが切ったブランチは agent.Agent が持つ。
  readonly branch: branch.Name;
};

// 選んだリポごとの置き場所 <taskDir>/<名前> を、選んだ順に決める。
// 名前はリポ名。選んだリポの中で名前がぶつかるか、名前が lead か orchestrator のときは、ぶつかったもの全部を <親フォルダ名>-<name> にする。
// macOS のファイルシステムは大文字と小文字を区別しないので、ぶつかるかは大文字と小文字を区別せずに見る。
// 同じリポを 2 回選ぶ(大文字と小文字を区別しない)か、<親フォルダ名>-<name> にしてもぶつかるときは ValidationError。
export function planCheckouts(taskDir: fspath.Abs, picks: readonly Pick[]): readonly Checkout[] {
  return plan(taskDir, [], picks);
}

// t に足すリポの置き場所 <t.dir>/<名前> を、選んだ順に決める。
// 今あるチェックアウト(ソロならソロのエージェントのもの)は名前もディレクトリも変えない(エージェントが動いている)。
// 足すリポは <name> にし、今あるチェックアウト、ほかの足すリポ、lead、orchestrator とぶつかるものだけを <親フォルダ名>-<name> にする。
// 今あるリポと同じリポを選ぶか、<親フォルダ名>-<name> にしてもぶつかるときは ValidationError。
export function planAdded(t: Task, picks: readonly Pick[]): readonly Checkout[] {
  return plan(t.dir, currentCheckouts(t), picks);
}

// t の末尾に cs を足した Task を返す。ソロのタスクなら ConflictError。
// cs は planAdded の結果を渡す前提で、名前は検査しない。
export function addCheckouts(t: Task, cs: readonly Checkout[]): Task {
  if (t.isSolo()) {
    throw new ConflictError("ソロのタスクにはリポジトリを追加できません");
  }
  return t.with({ checkouts: [...t.checkouts, ...cs] });
}

// 今あるチェックアウトを返す。ソロはソロのエージェントの worktree から作る。
export function currentCheckouts(t: Task): readonly Checkout[] {
  if (!t.isSolo()) {
    return [...t.checkouts];
  }
  return t.agents.map((a) => ({
    name: a.name,
    repo: a.repo,
    repoDir: a.repoDir,
    worktree: a.worktree,
    base: a.base,
    branch: branch.zeroName,
  }));
}

// existing の名前を変えずに残し、picks の置き場所を決める。返すのは picks の分だけ。
function plan(taskDir: fspath.Abs, existing: readonly Checkout[], picks: readonly Pick[]): readonly Checkout[] {
  const count = new Map<string, number>();
  const inc = (k: string) => count.set(k, (count.get(k) ?? 0) + 1);
  for (const c of existing) {
    inc(toLower(c.name.toString()));
  }
  picks.forEach((p, i) => {
    if (existing.some((c) => c.repo.equals(p.repo))) {
      throw new ValidationError(`このタスクにもうあるリポジトリです: ${p.repo.toString()}`);
    }
    if (picks.slice(0, i).some((q) => q.repo.equals(p.repo))) {
      throw new ValidationError(`同じリポジトリを 2 回選んでいます: ${p.repo.toString()}`);
    }
    inc(toLower(p.repo.name()));
  });
  const cs: Checkout[] = [];
  for (const p of picks) {
    let raw = p.repo.name();
    // リードの宛先の名前は、エージェントの名前にしない
    const reserved = [agent.leadName(), agent.legacyLeadName()].some((n) => equalFold(raw, n.toString()));
    if ((count.get(toLower(raw)) ?? 0) > 1 || reserved) {
      raw = p.repo.parent() + "-" + raw;
    }
    const name = agent.newName(raw);
    const taken = (c: Checkout) => sameDir(c.name, name);
    if (existing.some(taken) || cs.some(taken)) {
      throw new ValidationError(`リポジトリの置き場所の名前 ${name.toString()} がぶつかります`);
    }
    cs.push({
      name,
      repo: p.repo,
      repoDir: p.repoDir,
      worktree: taskDir.join(raw),
      base: p.base,
      branch: branch.zeroName,
    });
  }
  return cs;
}

// チェックアウトを名前(aurora)かリポの本体の絶対パスで引く。どちらでもなければ NotFoundError。
// 名前は大文字と小文字を区別せずに比べる(planAdded が区別せずに重ならないようにしている)。
// パスは repo.Path の equals で比べる(大文字と小文字、末尾の / の違いは同じリポとみなす)。
export function findCheckout(t: Task, ref: string): Checkout {
  let found = t.checkouts.find((c) => equalFold(c.name.toString(), ref));
  if (found === undefined) {
    const p = pathOf(ref);
    if (p.ok) {
      found = t.checkouts.find((c) => c.repo.equals(p.value));
    }
  }
  if (found === undefined) {
    throw new NotFoundError(`このタスクのリポジトリではありません: ${ref}`);
  }
  return found;
}

// ref がリポのパスとして読めれば返す。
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

// どのエージェントも使っていないチェックアウトを、checkouts の順に返す。
export function leadCheckouts(t: Task): readonly Checkout[] {
  return t.checkouts.filter((c) => !inUse(t, c));
}
