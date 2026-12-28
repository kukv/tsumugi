// Service.add の本体。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。
import type * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import { runAll, undoThenThrow } from "../internal/errors";
import type { Serial } from "../internal/serial";
import { requireBranchFree } from "./branch";
import type { Deps } from "./deps";
import { NeedBaseError } from "./errors";
import { pick } from "./pick";

// Added は add の結果。added はこの呼び出しで足したか(もうあったなら false で、checkout は今のもの)。
export type Added = {
  readonly checkout: task.Checkout;
  readonly added: boolean;
};

const pickBase = "。base に選んだものを渡して呼び直してください";
const dirTaken = "同じ名前のディレクトリがタスクの中にすでにあります: ";

// add は ref(チェックアウトの名前か、リポの名前か本体の絶対パス)のリポを、リードのいるタスクに足して保存し、
// TaskChanged を発行する。もうあるリポなら何もせず、今のチェックアウトを added: false で返す。
// base はデフォルトブランチの代わりに使うブランチ(undefined なら自動)。
// ソロのタスクは fetch の前に ConflictError で断る。
// デフォルトブランチが分からないときの NeedBaseError は、候補と次にすることを書いた ConflictError(cause に元のエラー)に包む。
// 候補が無い(リモートにブランチが無い、空のリポ)ときは、選べるものが無いので、最初のコミットを push するよう書く。
// 呼ぶのは道具だけで、道具は app/task を import せず、素通しすると候補が道具の結果に出ないため。
// worktree を作り始めたあとに失敗したら、この呼び出しで作った worktree とディレクトリを消してから投げる。
export async function add(
  d: Deps,
  mu: Serial,
  id: task.ID,
  ref: string,
  base: branch.Name | undefined,
  signal?: AbortSignal,
): Promise<Added> {
  const first = await d.tasks.find(id, signal);
  // 時間のかかる fetch の前に、ソロなら断る(足すものが無くても断る)
  task.addCheckouts(first, []);
  const existing = existingCheckout(first, ref);
  if (existing !== undefined) return { checkout: existing, added: false };

  const r = repo.resolve(ref, await d.repos.repos(signal));
  // fetch が固まっても、ほかのタスクの spawn と close を止めないよう、mu の外で検査する
  const picks = await pickOrAsk(d, r, base, signal);

  return mu.run(async () => {
    // fetch のあいだに、同じリポが足されたかもしれない
    const t = await d.tasks.find(id, signal);
    task.addCheckouts(t, []);
    const again = existingCheckout(t, r.toString());
    if (again !== undefined) return { checkout: again, added: false };
    if (t.branch !== undefined) {
      await requireBranchFree(d, t.branch, [r.dir()], "", signal);
    }
    const cs = task.planAdded(t, picks);
    await requireVacant(d, cs, signal);
    await addAdded(d, cs, signal);
    try {
      await d.tasks.update(id, (cur) => task.addCheckouts(cur, cs), signal);
    } catch (e) {
      return undoThenThrow(e, () => removeAdded(d, cs));
    }
    d.publisher.publish({ type: "TaskChanged", task: id });
    const [c] = cs;
    if (c === undefined) throw new Error("足したチェックアウトがありません");
    return { checkout: c, added: true };
  });
}

// existingCheckout は ref のチェックアウトがもうあれば返す。NotFoundError だけを「無い」とみなす。
export function existingCheckout(t: task.Task, ref: string): task.Checkout | undefined {
  try {
    return task.findCheckout(t, ref);
  } catch (e) {
    if (e instanceof NotFoundError) return undefined;
    throw e;
  }
}

// pickOrAsk は r を fetch して base を決める。NeedBaseError は、道具に読ませる ConflictError に包み直す。
async function pickOrAsk(
  d: Deps,
  r: repo.Path,
  base: branch.Name | undefined,
  signal?: AbortSignal,
): Promise<task.Pick[]> {
  try {
    return await pick(d, [{ repo: r, base }], signal);
  } catch (e) {
    if (!(e instanceof NeedBaseError)) throw e;
    if (e.candidates.length === 0) {
      throw new ConflictError(
        `${e.repo.toString()} のリモートにブランチがありません。空のリポジトリなら、最初のコミットを push してから追加してください`,
        { cause: e },
      );
    }
    const names = e.candidates.map((b) => b.toString()).join(", ");
    throw new ConflictError(`${e.repo.toString()} のデフォルトブランチが分かりません。候補: ${names}${pickBase}`, {
      cause: e,
    });
  }
}

// requireVacant は足すリポの置き場所のディレクトリが、どれもまだ無いことを確かめる。
// 片付けで消すのは、ここで無いと確かめたディレクトリだけにする。
export async function requireVacant(d: Deps, cs: readonly task.Checkout[], signal?: AbortSignal): Promise<void> {
  for (const c of cs) {
    if (await d.dirs.exists(c.worktree, signal)) {
      throw new ConflictError(dirTaken + c.worktree.toString());
    }
  }
}

// addAdded は足すリポごとに detached の worktree を作る。途中で失敗したら、作った分を消す。
// 失敗したリポのディレクトリも消す(git が途中まで作って残すと、やり直すたびに「すでにある」で断られる。
// requireVacant で無いと確かめたディレクトリなので、消しても利用者のものは失わない)。片づけは取り消さない。
export async function addAdded(d: Deps, cs: readonly task.Checkout[], signal?: AbortSignal): Promise<void> {
  for (const [i, c] of cs.entries()) {
    try {
      await d.git.addDetachedWorktree(c.repoDir, c.worktree, c.base, signal);
    } catch (e) {
      return undoThenThrow(e, () => runAll([() => removeAdded(d, cs.slice(0, i)), () => d.dirs.removeAll(c.worktree)]));
    }
  }
}

// removeAdded は add で作った worktree を本体から消し、それぞれのディレクトリを消す。
// タスクのディレクトリは消さない(ほかのエージェントの worktree と、その未コミットの変更が中にある)。
// そのため create の cleanup と addWorktrees はここから呼ばない。
export function removeAdded(d: Deps, cs: readonly task.Checkout[]): Promise<void> {
  return runAll(
    cs.flatMap((c) => [() => d.git.removeWorktree(c.repoDir, c.worktree, true), () => d.dirs.removeAll(c.worktree)]),
  );
}
