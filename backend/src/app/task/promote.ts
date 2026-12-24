// Service.promote の本体(Go の internal/app/task/promote.go に当たる)。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。
import * as agent from "../../domain/agent/agent";
import { ConflictError } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import { runAll, undoThenThrow } from "../internal/errors";
import type { Serial } from "../internal/serial";
import { requireBranchFree } from "./branch";
import { type Deps, pick, type RepoChoice, repoDirs } from "./service";

// PromoteInput はソロのタスクを昇格するときの入力。repos は足すリポで、0 個でもよい。
export type PromoteInput = {
  readonly task: task.ID;
  readonly repos: readonly RepoChoice[];
};

const dirTaken = "同じ名前のディレクトリがタスクの中にすでにあります: ";

// promote はソロのタスクに足すリポの worktree を作り、オーケストレーターのいるタスクにして保存し、TaskChanged を発行する。
// ソロのエージェントは止めず、その worktree にも触れない。プロセスは起動しない(引き継ぎは orchestration.Service が行う)。
// worktree を作り始めたあとに失敗したら、この呼び出しで作った worktree だけを消してから投げる。
export async function promote(d: Deps, mu: Serial, input: PromoteInput, signal?: AbortSignal): Promise<task.Task> {
  const first = await d.tasks.find(input.task, signal);
  // 時間のかかる fetch の前に断る
  first.requireSolo();
  // fetch が固まっても、ほかのタスクの spawn と close を止めないよう、mu の外で検査する
  const picks = await pick(d, input.repos, signal);

  return mu.run(async () => {
    // fetch のあいだに、ほかの昇格が通ったか、ソロのエージェントがブランチ名を決めたかもしれない
    const t = await d.tasks.find(input.task, signal);
    t.requireSolo();
    // 決まっていなければ、名前を決めるときに足したリポも含めて確かめる
    if (!t.branch.isZero()) {
      await requireBranchFree(d, t.branch, repoDirs(picks), "", signal);
    }
    const cs = t.planAdded(picks);
    await requireVacant(d, cs, signal);
    await addAdded(d, cs, signal);
    const o = agent.newOrchestrator(d.newAgentID(), t.dir);
    let got: task.Task;
    try {
      got = await d.tasks.update(t.id, (cur) => cur.promote(o, cs), signal);
    } catch (e) {
      return undoThenThrow(e, () => removeAdded(d, cs));
    }
    d.publisher.publish({ type: "TaskChanged", task: t.id });
    return got;
  });
}

// requireVacant は足すリポの置き場所のディレクトリが、どれもまだ無いことを確かめる。
// 片付けで消すのは、ここで無いと確かめたディレクトリだけにする。
async function requireVacant(d: Deps, cs: readonly task.Checkout[], signal?: AbortSignal): Promise<void> {
  for (const c of cs) {
    if (await d.dirs.exists(c.worktree, signal)) {
      throw new ConflictError(dirTaken + c.worktree.toString());
    }
  }
}

// addAdded は足すリポごとに detached の worktree を作る。途中で失敗したら、作った分を消す。
// 失敗したリポのディレクトリも消す(git が途中まで作って残すと、やり直すたびに「すでにある」で断られる。
// requireVacant で無いと確かめたディレクトリなので、消しても利用者のものは失わない)。片づけは取り消さない。
async function addAdded(d: Deps, cs: readonly task.Checkout[], signal?: AbortSignal): Promise<void> {
  for (const [i, c] of cs.entries()) {
    try {
      await d.git.addDetachedWorktree(c.repoDir, c.worktree, c.base, signal);
    } catch (e) {
      return undoThenThrow(e, () =>
        runAll([() => removeAdded(d, cs.slice(0, i)), () => d.dirs.removeAll(c.worktree)]),
      );
    }
  }
}

// removeAdded は昇格で作った worktree を本体から消し、それぞれのディレクトリを消す。
// タスクのディレクトリは消さない(ソロのエージェントの worktree と、その未コミットの変更が中にある)。
// そのため create の cleanup と addWorktrees はここから呼ばない。
function removeAdded(d: Deps, cs: readonly task.Checkout[]): Promise<void> {
  return runAll(
    cs.flatMap((c) => [
      () => d.git.removeWorktree(c.repoDir, c.worktree, true),
      () => d.dirs.removeAll(c.worktree),
    ]),
  );
}
