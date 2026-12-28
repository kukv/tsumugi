// Service.cutBranch の本体と、ブランチが空いているかの確かめ。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。
import type * as agent from "../../domain/agent/agent";
import type * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as task from "../../domain/task/task";
import { undoThenThrow } from "../internal/errors";
import type { Deps } from "./service";

// requireBranchFree の hint。エージェントが道具の結果として読む。
export const hintRename = "。別の名前で呼び直してください";
const hintFixed = "。このタスクのブランチ名は決まっているので、利用者に知らせてください";

// requireBranchFree は repoDirs のどの本体にも、ブランチ b がローカルにも origin にも無いことを確かめる。fetch はしない。
// hint は断る文の終わりに付ける、次にすること(付けないなら空)。
export async function requireBranchFree(
  d: Deps,
  b: branch.Name,
  repoDirs: readonly fspath.Abs[],
  hint: string,
  signal?: AbortSignal,
): Promise<void> {
  for (const dir of repoDirs) {
    if (await d.git.branchExists(dir, b, signal)) {
      throw new ConflictError(`同じ名前のブランチが ${dir.toString()} にすでにあります: ${b.toString()}${hint}`);
    }
  }
}

// cutBranch はまだブランチの無いエージェント caller の worktree にブランチを切り、保存して TaskChanged を発行し、切った名前を返す。
// タスクのブランチ名がまだ決まっていなければ proposed に決める(task.resolveBranch)。未コミットの変更はそのまま残る。
// spawn と名前を決め合わず、close の途中で切らないよう、Service が mu の中で呼ぶ。
export async function cutBranch(
  d: Deps,
  id: task.ID,
  caller: agent.ID,
  proposed: branch.Name,
  signal?: AbortSignal,
): Promise<branch.Name> {
  const t = await d.tasks.find(id, signal);
  const a = task.unbranched(t, caller);
  const name = task.resolveBranch(t, proposed);
  // 決まったあとは、ほかのリポに自分たちが作ったブランチがあるので、自分のリポだけを確かめる
  let dirs: readonly fspath.Abs[] = [a.repoDir];
  let hint = hintFixed;
  if (t.branch === undefined) {
    dirs = task.repoDirs(t);
    hint = hintRename;
  }
  await requireBranchFree(d, name, dirs, hint, signal);
  await d.git.switchCreate(a.worktree, name, signal);
  try {
    await d.tasks.update(id, (cur) => task.giveBranch(cur, caller, name), signal);
  } catch (e) {
    // エージェントが使っている worktree なので、コミットとファイルを動かさずに、切ったブランチだけを取り消す(取り消さない)
    return undoThenThrow(e, () => d.git.undoSwitchCreate(a.worktree, name));
  }
  d.publisher.publish({ type: "TaskChanged", task: id });
  return name;
}

// cutLeadBranch はリードの worktree(名前が worktree の、どのエージェントにも渡していないチェックアウト)にブランチを切り、
// 保存して TaskChanged を発行し、切った名前を返す。タスクのブランチ名がまだ決まっていなければ proposed に決める。
// エージェントが使っているか、もうブランチのあるチェックアウトなら、git に触れずに ConflictError(task.giveCheckoutBranch)。
// cutBranch と同じ理由で、Service が mu の中で呼ぶ。
export async function cutLeadBranch(
  d: Deps,
  id: task.ID,
  worktree: agent.Name,
  proposed: branch.Name,
  signal?: AbortSignal,
): Promise<branch.Name> {
  const t = await d.tasks.find(id, signal);
  const name = task.resolveBranch(t, proposed);
  // 切れるかを git に触れる前に確かめる(保存するのは update の中で読み直したもの)
  task.giveCheckoutBranch(t, worktree, name);
  const c = task.findCheckout(t, worktree.toString());
  let dirs: readonly fspath.Abs[] = [c.repoDir];
  let hint = hintFixed;
  if (t.branch === undefined) {
    dirs = task.repoDirs(t);
    hint = hintRename;
  }
  await requireBranchFree(d, name, dirs, hint, signal);
  await d.git.switchCreate(c.worktree, name, signal);
  try {
    await d.tasks.update(id, (cur) => task.giveCheckoutBranch(task.withBranch(cur, name), worktree, name), signal);
  } catch (e) {
    // リードの未コミットの変更を残すため、コミットとファイルを動かさずに、切ったブランチだけを取り消す(取り消さない)
    return undoThenThrow(e, () => d.git.undoSwitchCreate(c.worktree, name));
  }
  d.publisher.publish({ type: "TaskChanged", task: id });
  return name;
}
