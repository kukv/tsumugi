// Service.add の本体。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。
import type * as branch from "../../domain/branch/branch";
import { ConflictError, NotFoundError } from "../../domain/errors";
import type { Maybe } from "../../domain/maybe";
import * as repo from "../../domain/repo/repo";
import type * as task from "../../domain/task/task";
import { undoThenThrow } from "../internal/errors";
import type { Serial } from "../internal/serial";
import { requireBranchFree } from "./branch";
import { addAdded, removeAdded, requireVacant } from "./promote";
import { type Added, type Deps, NeedBaseError, pick } from "./service";

const pickBase = "。base に選んだものを渡して呼び直してください";

// add は ref(チェックアウトの名前か、リポの名前か本体の絶対パス)のリポを、オーケストレーターのいるタスクに足して保存し、
// TaskChanged を発行する。もうあるリポなら何もせず、今のチェックアウトを added: false で返す。
// base はデフォルトブランチの代わりに使うブランチ(空の値なら自動)。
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
  base: branch.Name,
  signal?: AbortSignal,
): Promise<Added> {
  const first = await d.tasks.find(id, signal);
  // 時間のかかる fetch の前に、ソロなら断る(足すものが無くても断る)
  first.addCheckouts([]);
  const existing = existingCheckout(first, ref);
  if (existing.ok) return { checkout: existing.value, added: false };

  const r = repo.resolve(ref, await d.repos.repos(signal));
  // fetch が固まっても、ほかのタスクの spawn と close を止めないよう、mu の外で検査する
  const picks = await pickOrAsk(d, r, base, signal);

  return mu.run(async () => {
    // fetch のあいだに、同じリポが足されたかもしれない
    const t = await d.tasks.find(id, signal);
    t.addCheckouts([]);
    const again = existingCheckout(t, r.toString());
    if (again.ok) return { checkout: again.value, added: false };
    if (!t.branch.isZero()) {
      await requireBranchFree(d, t.branch, [r.dir()], "", signal);
    }
    const cs = t.planAdded(picks);
    await requireVacant(d, cs, signal);
    await addAdded(d, cs, signal);
    try {
      await d.tasks.update(id, (cur) => cur.addCheckouts(cs), signal);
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
function existingCheckout(t: task.Task, ref: string): Maybe<task.Checkout> {
  try {
    return { ok: true, value: t.findCheckout(ref) };
  } catch (e) {
    if (e instanceof NotFoundError) return { ok: false };
    throw e;
  }
}

// pickOrAsk は r を fetch して base を決める。NeedBaseError は、道具に読ませる ConflictError に包み直す。
async function pickOrAsk(d: Deps, r: repo.Path, base: branch.Name, signal?: AbortSignal): Promise<task.Pick[]> {
  try {
    return await pick(d, [{ repo: r, base }], signal);
  } catch (e) {
    if (!(e instanceof NeedBaseError)) throw e;
    if (e.candidates.length === 0) {
      throw new ConflictError(
        `${e.repo.toString()} のリモートにブランチがありません。空のリポジトリなら、最初のコミットを push してから足してください`,
        { cause: e },
      );
    }
    const names = e.candidates.map((b) => b.toString()).join(", ");
    throw new ConflictError(
      `${e.repo.toString()} のデフォルトブランチが分かりません。候補: ${names}${pickBase}`,
      { cause: e },
    );
  }
}
