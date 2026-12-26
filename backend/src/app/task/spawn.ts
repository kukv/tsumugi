// Service.spawn の本体。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。
import * as agent from "../../domain/agent/agent";
import type * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import { runAll, undoThenThrow } from "../internal/errors";
import { hintRename, requireBranchFree } from "./branch";
import type { Deps } from "./service";

const branchTaken = "同じ名前のブランチがすでにあります: ";

// spawn は ref(チェックアウトの名前かリポのフルパス)のリポにエージェントを 1 体増やして保存し、TaskChanged を発行する。
// プロセスは起動しない。
// proposed はブランチ名(渡していなければ空の値)。まだ決まっていないタスクは、ここで決めて保存する(task.Task.resolveBranch)。
// review は依頼したリードのセッションが spec の承認を求めるか(起動のときのワークスペースの設定)。真なら承認待ち、偽なら承認済みで作る。
// 作る時点のワークスペースの設定は見ない(リードが ws_approve を持たないまま、承認待ちのシニアができないように)。
// 保存の前に失敗したら、そこまでに作ったもの(worktree とブランチ)を片づけてから投げる。
// 同時に呼ばれると同じチェックアウトや同じ -2 を選び合い、負けた側の後始末が勝った側の worktree を消すので、Service が mu の中で呼ぶ。
export async function spawn(
  d: Deps,
  id: task.ID,
  ref: string,
  proposed: branch.Name,
  review: boolean,
  signal?: AbortSignal,
): Promise<agent.Agent> {
  const t = await d.tasks.find(id, signal);
  const c = t.findCheckout(ref);
  const name = t.resolveBranch(proposed);
  // 名前を決めるときだけ確かめる。決まったあとは、自分たちが作ったブランチがある
  if (t.branch.isZero()) {
    await requireBranchFree(d, name, t.repoDirs(), hintRename, signal);
  }
  const plan = t.planSpawn(c, name, await touched(d, t, c, signal));
  const a = await spawnPlan(d, id, name, plan, agent.initialApproval(review), signal);
  d.publisher.publish({ type: "TaskChanged", task: id });
  return a;
}

// touched はリードがチェックアウト c を触ったか(ブランチを切ったか、未コミット・未 push がある)を返す。
// シニアが使っているチェックアウトは planSpawn が渡さないので調べない(worktree が消えていても増やせるように)。
async function touched(d: Deps, t: task.Task, c: task.Checkout, signal?: AbortSignal): Promise<boolean> {
  if (t.inUse(c)) {
    return false;
  }
  if (!c.branch.isZero()) {
    return true;
  }
  return !(await d.git.dirtiness(c.worktree, signal)).isClean();
}

// spawnPlan は plan の worktree とブランチを用意し、承認の状態 approval のエージェントをタスクに足して保存する。
// タスクのブランチ名 name も同じ保存で決める(失敗したら決まらないまま残る)。片づけは取り消さない。
async function spawnPlan(
  d: Deps,
  id: task.ID,
  name: branch.Name,
  plan: task.SpawnPlan,
  approval: agent.Approval,
  signal?: AbortSignal,
): Promise<agent.Agent> {
  const c = plan.checkout;
  if (plan.newWorktree) {
    await addSpawnWorktree(d, plan, signal);
  }
  try {
    await d.git.switchCreate(plan.worktree, plan.branch, signal);
  } catch (e) {
    return undoThenThrow(e, () => rollback(d, plan, false));
  }
  const a = agent.newAgent(d.newAgentID(), plan.name, c.repo, c.repoDir, plan.worktree, plan.branch, c.base, approval);
  try {
    await d.tasks.update(id, (cur) => cur.withBranch(name).addAgent(a), signal);
  } catch (e) {
    return undoThenThrow(e, () => rollback(d, plan, true));
  }
  return a;
}

// addSpawnWorktree は plan の worktree を detached で作る。plan のブランチがもうあれば ConflictError。
async function addSpawnWorktree(d: Deps, plan: task.SpawnPlan, signal?: AbortSignal): Promise<void> {
  const c = plan.checkout;
  if (await d.git.branchExists(c.repoDir, plan.branch, signal)) {
    throw new ConflictError(branchTaken + plan.branch.toString());
  }
  await d.git.addDetachedWorktree(c.repoDir, plan.worktree, c.base, signal);
}

// rollback は spawn が作ったものを片づける。新しい worktree は消し、使い回したチェックアウトは誰も使っていない元の形
// (origin/<base> の detached)に戻す。branched なら、作ったばかりのブランチも消す(同じ名前でやり直せるように)。
// 作ったばかりのブランチにはコミットが無く base に取り込み済みなので、deleteBranchIfMerged が利用者の変更を消すことはない。
function rollback(d: Deps, plan: task.SpawnPlan, branched: boolean): Promise<void> {
  const c = plan.checkout;
  const steps: (() => Promise<unknown>)[] = [];
  if (plan.newWorktree) {
    steps.push(() => d.git.removeWorktree(c.repoDir, plan.worktree, true));
  } else if (branched) {
    steps.push(() => d.git.detach(plan.worktree, c.base));
  }
  if (branched) {
    steps.push(() => d.git.deleteBranchIfMerged(c.repoDir, plan.branch, c.base));
  }
  return runAll(steps);
}
