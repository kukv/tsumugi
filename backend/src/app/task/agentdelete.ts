// 閉じたエージェントを、worktree も記録も消す(deleteAgent)のと、消す前に残る変更を調べる(inspect)本体。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。deleteAgent は mu の中で呼ぶ。
import type * as agent from "../../domain/agent/agent";
import { NotFoundError } from "../../domain/errors";
import * as task from "../../domain/task/task";
import { removeWorktree } from "./close";
import type { Deps } from "./deps";

// inspect は a を消すと失うか、ローカルのブランチに残る変更を調べる。worktree のディレクトリが無ければ、ブランチのコミットだけで数える。
// 未 push のコミットは、worktree が別のブランチに移っていても、discard で消えるエージェントのブランチの分を数える。
export async function inspect(d: Deps, a: agent.Agent, signal?: AbortSignal): Promise<task.Remains> {
  const onBranch =
    a.branch === undefined ? new task.Dirtiness({}) : await d.git.branchDirtiness(a.repoDir, a.branch, signal);
  if (!(await d.dirs.exists(a.worktree, signal))) return { agent: a, dirtiness: onBranch, stray: 0 };
  const { uncommitted, submodules } = await d.git.dirtiness(a.worktree, signal);
  const stray = await d.git.countStray(a.worktree, signal);
  const dirtiness = new task.Dirtiness({ uncommitted, submodules, unpushed: onBranch.unpushed + stray });
  return { agent: a, dirtiness, stray };
}

// deleteAgent は id の閉じたエージェントを消し、TaskChanged を発行する。閉じていなければ ConflictError。もういなければ何もしない。
// 失うものがあれば何も消さずに、残る変更を返す。discard なら、失うものごと、取り込んでいないローカルブランチも消す。
// discard でないか、失うものが無ければ、ローカルブランチは取り込み済みのときだけ消す。origin のブランチには触れない。
// 途中で失敗しても、閉じたまま残るので、もう一度呼べば続きから片づく(消えた worktree とブランチと記録は消し済みとして進む)。
// エージェントが先に消えるとやり直せないので、タスクからは最後に外す。
export async function deleteAgent(
  d: Deps,
  id: agent.ID,
  discard: boolean,
  signal?: AbortSignal,
): Promise<task.Remains | undefined> {
  let t;
  try {
    t = await d.tasks.findByAgent(id, signal);
  } catch (e) {
    // 業務上の分岐: 自動で消すのと重なっただけなら、頼まれたことは済んでいる
    if (e instanceof NotFoundError) return undefined;
    throw e;
  }
  t.requireActive();
  // 閉じていないものは、何かを消す前にここで断る
  task.removeAgent(t, id);
  const a = t.agents.find((x) => x.id.equals(id));
  if (a === undefined) return undefined;
  let remains = await inspect(d, a, signal);
  if (!discard && !task.isDisposable(remains)) return remains;
  await d.stopper.retire(id, signal);
  const running = d.launches.isRunning(a.worktree);
  // 終わっているものも、起動の一覧から外す
  await d.launches.stopWorktree(a.worktree);
  if (running) {
    // 止まる直前にアプリが書いたファイルを消さないよう、もう一度確かめる
    remains = await inspect(d, a, signal);
    if (!discard && !task.isDisposable(remains)) return remains;
  }
  await removeWorktree(d, { name: a.name, dir: a.worktree, repoDir: a.repoDir, branch: a.branch }, signal);
  await d.configRoots.remove(a, signal);
  if (a.branch !== undefined && !a.branch.equals(a.base)) {
    if (discard && !task.isDisposable(remains)) await d.git.deleteBranch(a.repoDir, a.branch, signal);
    else await d.git.deleteBranchIfMerged(a.repoDir, a.branch, a.base, signal);
  }
  await d.timeline.delete(id, signal);
  await d.outbox.delete(id, signal);
  await d.contexts.delete(id, signal);
  await d.attachments.delete(id, signal);
  await d.tasks.update(t.id, (cur) => task.removeAgent(cur, id), signal);
  d.publisher.publish({ type: "TaskChanged", task: t.id });
  return undefined;
}
