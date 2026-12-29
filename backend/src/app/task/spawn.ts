// Service.spawn と Service.requireSpawnable の本体。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。
import * as agent from "../../domain/agent/agent";
import type * as branch from "../../domain/branch/branch";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as repo from "../../domain/repo/repo";
import * as task from "../../domain/task/task";
import { runAll, undoThenThrow } from "../internal/errors";
import { existingCheckout } from "./add";
import { hintRename, requireBranchFree } from "./branch";
import type { Deps } from "./deps";

const hintRetry = "。もう一度 ws_spawn してください";

// spawn は ref(チェックアウトの名前かリポのフルパス)のリポにエージェントを 1 体増やして保存し、TaskChanged を発行する。
// プロセスは起動しない。
// proposed はブランチ名(渡していなければ undefined)。まだ決まっていないタスクは、ここで決めて保存する(task.resolveBranch)。
// title は画面に出す表示名。
// review は依頼したリードのセッションが spec の承認を求めるか(起動のときのワークスペースの設定)。真なら承認待ち、偽なら承認済みで作る。
// 作る時点のワークスペースの設定は見ない(リードが ws_approve を持たないまま、承認待ちのエージェントができないように)。
// 保存の前に失敗したら、そこまでに作ったもの(worktree とブランチ)を片づけてから投げる。
// 同時に呼ばれると同じチェックアウトや同じ -2 を選び合い、負けた側の後始末が勝った側の worktree を消すので、Service が mu の中で呼ぶ。
export async function spawn(
  d: Deps,
  id: task.ID,
  ref: string,
  proposed: branch.Name | undefined,
  title: agent.Title,
  review: boolean,
  signal?: AbortSignal,
): Promise<agent.Agent> {
  const t = await d.tasks.find(id, signal);
  const c = task.findCheckout(t, ref);
  const name = task.requireSpawnable(t, proposed);
  await requireDecidable(d, t, name, task.repoDirs(t), signal);
  const start = await reusableCommit(d, t, c, signal);
  const plan = await freePlan(d, t, c, name, start !== undefined, signal);
  const a = await spawnPlan(d, id, name, plan, start, title, agent.initialApproval(review), signal);
  d.publisher.publish({ type: "TaskChanged", task: id });
  return a;
}

// requireSpawnable は、ws_spawn が ref(チェックアウトの名前か、リポの名前か本体の絶対パス)のリポを足す前に、
// spawn と同じ決まりで、git の書き換えの前に分かる理由で断る(task.Task.requireSpawnable と requireDecidable)。
// タスクにまだ無いリポは、本体のディレクトリでもブランチの空きを確かめる。何も書き換えない。
export async function requireSpawnable(
  d: Deps,
  id: task.ID,
  ref: string,
  proposed: branch.Name | undefined,
  signal?: AbortSignal,
): Promise<void> {
  const t = await d.tasks.find(id, signal);
  const name = task.requireSpawnable(t, proposed);
  if (t.branch !== undefined) return;
  const dirs = [...task.repoDirs(t)];
  if (existingCheckout(t, ref) === undefined) {
    const dir = repo.resolve(ref, await d.repos.repos(signal)).dir();
    if (!dirs.some((x) => x.equals(dir))) dirs.push(dir);
  }
  await requireDecidable(d, t, name, dirs, signal);
}

// requireDecidable は、t のブランチ名をまだ決めていないとき、決める名前 name のブランチが repoDirs のどの本体にも無いことを確かめる。
// 決まったあとは確かめない(自分たちが作ったブランチがある)。
async function requireDecidable(
  d: Deps,
  t: task.Task,
  name: branch.Name,
  repoDirs: readonly fspath.Abs[],
  signal?: AbortSignal,
): Promise<void> {
  if (t.branch === undefined) {
    await requireBranchFree(d, name, repoDirs, hintRename, signal);
  }
}

// reusableCommit は、チェックアウト c をそのままエージェントに渡してよければ、その HEAD の SHA を返す。渡せなければ undefined。
// 渡せるのは、リードが触っておらず(ブランチも未コミットの変更も無い)、HEAD が origin の base の先端と同じときだけ。
// 手元の origin/* はエージェントが書き換えられるので、先端は origin に直に聞く。つながらなければ投げる。
// 先端と同じなら未 push のコミットは無いので、dirtiness の unpushed(手元の origin/* で数える)は見ない。
// エージェントが使っているチェックアウトは planSpawn が渡さないので調べない(worktree が消えていても増やせるように)。
async function reusableCommit(
  d: Deps,
  t: task.Task,
  c: task.Checkout,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (task.inUse(t, c) || c.branch !== undefined) return undefined;
  const latest = await d.git.remoteCommit(c.repoDir, c.base, signal);
  if ((await d.git.headCommit(c.worktree, signal)) !== latest) return undefined;
  const { uncommitted } = await d.git.dirtiness(c.worktree, signal);
  return uncommitted.length === 0 ? latest : undefined;
}

// freePlan は、worktree の置き場とブランチが両方とも空いている計画を返す。どちらかが使われていれば、次の番号に進む。
async function freePlan(
  d: Deps,
  t: task.Task,
  c: task.Checkout,
  name: branch.Name,
  reusable: boolean,
  signal?: AbortSignal,
): Promise<task.SpawnPlan> {
  const taken: agent.Name[] = [];
  for (;;) {
    const plan = task.planSpawn(t, c, name, reusable, taken);
    if (!plan.newWorktree) return plan;
    const used =
      (await d.git.branchExists(c.repoDir, plan.branch, signal)) || (await d.dirs.exists(plan.worktree, signal));
    if (!used) return plan;
    taken.push(plan.name);
  }
}

// spawnPlan は plan の worktree とブランチを用意し、表示名 title と承認の状態 approval のエージェントをタスクに足して保存する。
// タスクのブランチ名 name も同じ保存で決める(失敗したら決まらないまま残る)。片づけは取り消さない。
// 使い回すときは、確かめてからブランチを切るまでにリードの git が HEAD を動かせるので、切ったあとに start のままかを確かめ直す。
async function spawnPlan(
  d: Deps,
  id: task.ID,
  name: branch.Name,
  plan: task.SpawnPlan,
  start: string | undefined,
  title: agent.Title,
  approval: agent.Approval,
  signal?: AbortSignal,
): Promise<agent.Agent> {
  const c = plan.checkout;
  if (plan.newWorktree) {
    await d.git.addDetachedWorktree(c.repoDir, plan.worktree, c.base, signal);
  }
  try {
    await d.git.switchCreate(plan.worktree, plan.branch, signal);
  } catch (e) {
    return undoThenThrow(e, () => rollback(d, plan, false));
  }
  const a = agent
    .newAgent(d.newAgentID(), plan.name, c.repo, c.repoDir, plan.worktree, plan.branch, c.base, approval)
    .with({ title });
  try {
    if (!plan.newWorktree && (await d.git.headCommit(plan.worktree, signal)) !== start) {
      throw new ConflictError(`${plan.name.toString()} の worktree の状態が途中で変わりました${hintRetry}`);
    }
    await d.tasks.update(id, (cur) => task.addAgent(task.withBranch(cur, name), a), signal);
  } catch (e) {
    return undoThenThrow(e, () => rollback(d, plan, true));
  }
  return a;
}

// rollback は spawn が作ったものを片づける。branched は plan のブランチを切ったあとか。
// 新しい worktree は、作ったばかりのブランチごと消す(同じ名前でやり直せるように)。そのブランチにはコミットが無く
// base に取り込み済みなので、deleteBranchIfMerged が利用者の変更を消すことはない。
// 使い回したチェックアウトは、今のコミットのまま detached に戻してブランチを消す(割り込んだコミットも HEAD に残る)。
async function rollback(d: Deps, plan: task.SpawnPlan, branched: boolean): Promise<void> {
  const c = plan.checkout;
  if (!plan.newWorktree) {
    if (branched) await d.git.undoSwitchCreate(plan.worktree, plan.branch);
    return;
  }
  const steps: (() => Promise<unknown>)[] = [() => d.git.removeWorktree(c.repoDir, plan.worktree, true)];
  if (branched) steps.push(() => d.git.deleteBranchIfMerged(c.repoDir, plan.branch, c.base));
  await runAll(steps);
}
