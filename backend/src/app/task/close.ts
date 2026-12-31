// タスクの終わり方。閉じる(close)、変更ごと捨てる(discard)、アーカイブする(archive)と戻す(restore)。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。checkClose のほかは、Service が mu の中で呼ぶ
// (途中の spawn が終わってから読み、閉じ終わるまで spawn を待たせるため)。
import { ConflictError, errorText } from "../../domain/errors";
import * as task from "../../domain/task/task";
import type { Deps } from "./deps";

const closeStopped = "途中で停止しました。もう一度削除してください: ";

// dirtiness は worktree ごとの未コミット・未 push を返す(キーは worktree の toString())。
// worktree のディレクトリが無ければ、ブランチのコミットだけで数える。
// ブランチの無い worktree(Worktree.branch が undefined)は detached で、数えるブランチが無いので、
// ディレクトリが無ければ clean とする。
async function dirtiness(d: Deps, t: task.Task, signal?: AbortSignal): Promise<Map<string, task.Dirtiness>> {
  const got = new Map<string, task.Dirtiness>();
  for (const w of t.worktrees()) {
    const present = await d.dirs.exists(w.dir, signal);
    let dirt = new task.Dirtiness({});
    if (present) {
      dirt = await d.git.dirtiness(w.dir, signal);
    } else if (w.branch !== undefined) {
      dirt = await d.git.branchDirtiness(w.repoDir, w.branch, signal);
    }
    got.set(w.dir.toString(), dirt);
  }
  return got;
}

// checkClose はタスクを閉じるのを妨げる worktree を返す。
export async function checkClose(d: Deps, id: task.ID, signal?: AbortSignal): Promise<readonly task.Blocker[]> {
  const t = await d.tasks.find(id, signal);
  return t.blockers(await dirtiness(d, t, signal));
}

// archive はエージェントを全員止め、タスクをアーカイブして保存し、TaskChanged を発行する。
// worktree もブランチも記録も消さないので、未コミット・未 push があってもよい。
// 止めたままにして、以後の送信を断る(アプリを開き直したあとは、保存した印で session.Manager が断る)。
// 途中で失敗したら、全員を reinstate してから投げる。
export async function archive(d: Deps, id: task.ID, signal?: AbortSignal): Promise<void> {
  const t = await d.tasks.find(id, signal);
  await retire(
    d,
    t,
    async () => {
      await d.tasks.update(id, (cur) => cur.archive(), signal);
    },
    signal,
  );
  d.publisher.publish({ type: "TaskChanged", task: id });
}

// restore はタスクをアーカイブから戻して保存し、また送れるようにして TaskChanged を発行する。
// エージェントは起こさない(次に送ったときに、続きから起動する)。
export async function restore(d: Deps, id: task.ID, signal?: AbortSignal): Promise<void> {
  const t = await d.tasks.update(id, (cur) => cur.restore(), signal);
  for (const a of t.members()) {
    await d.stopper.reinstate(a.id);
  }
  d.publisher.publish({ type: "TaskChanged", task: id });
}

// close はタスクを閉じ、消したら TaskListChanged を発行する。未コミット・未 push があれば、何も消さずに ConflictError を投げる。
// 途中で失敗しても、もう一度呼べば残りを片づけられる(消えた worktree とブランチとメンバーの記録は消し済みとして進む)。
// 全員を引退させたあとで失敗したときは、もう一度閉じるよう伝える ConflictError(cause に元のエラー)を投げる。
// 素通しすると internal になり、引退したまま誰にも送れないことと、閉じ直せば片づくことが利用者に見えないため。
export async function close(d: Deps, id: task.ID, signal?: AbortSignal): Promise<void> {
  const t = await d.tasks.find(id, signal);
  await requireClosable(d, t, signal);
  // 止まる直前にエージェントが書いたファイルを force で消さないよう、止めてからもう一度確かめる
  await retire(d, t, () => requireClosable(d, t, signal), signal);
  await remove(d, t, false, signal);
}

// discard は未コミット・未 push の変更ごとタスクを閉じ、取り込んでいないローカルブランチも消す。
// TaskListChanged は close と同じ。変更の有無は調べない。origin のブランチには触れない。途中で失敗したときの扱いは close と同じ。
export async function discard(d: Deps, id: task.ID, signal?: AbortSignal): Promise<void> {
  const t = await d.tasks.find(id, signal);
  await retire(d, t, async () => {}, signal);
  await remove(d, t, true, signal);
}

// remove は止め終えたタスクを、メンバーの記録ごと消す。discard なら取り込んでいないブランチも消す。
async function remove(d: Deps, t: task.Task, discard: boolean, signal?: AbortSignal): Promise<void> {
  try {
    await dismantle(d, t, discard, signal);
  } catch (e) {
    // 全員を引退させたまま止まり、もう一度閉じるまで誰にも送れないので、それを伝える
    throw new ConflictError(closeStopped + errorText(e), { cause: e });
  }
}

// dismantle は worktree とタスクのディレクトリ、エージェントの設定の写し、ローカルブランチ(discard でなければ取り込み済みだけ)、メンバーの記録を消し、タスクを消す。
// タスクを消したら TaskListChanged を発行する。
// タスクが先に消えるとやり直せないので、タスクは最後に消す。git の失敗で会話を先に失わないよう、メンバーの記録はブランチのあとに消す。
async function dismantle(d: Deps, t: task.Task, discard: boolean, signal?: AbortSignal): Promise<void> {
  for (const w of t.worktrees()) {
    await removeWorktree(d, w, signal);
  }
  await d.dirs.removeAll(t.dir, signal);
  for (const a of t.agents) {
    await d.configRoots.remove(a, signal);
  }
  for (const { repoDir, branch: b, base } of [...t.agents, ...t.checkouts]) {
    if (b === undefined) continue;
    if (!discard) {
      await d.git.deleteBranchIfMerged(repoDir, b, base, signal);
    } else if (!b.equals(base)) {
      await d.git.deleteBranch(repoDir, b, signal);
    }
  }
  for (const a of t.members()) {
    await d.timeline.delete(a.id, signal);
    await d.outbox.delete(a.id, signal);
    await d.contexts.delete(a.id, signal);
    await d.attachments.delete(a.id, signal);
  }
  await d.tasks.delete(t.id, signal);
  d.publisher.publish({ type: "TaskListChanged" });
}

// retire はメンバー全員を retire で止め(閉じる途中に届いたメッセージでプロセスを起こさないため)、起動したアプリも止め、止めたあとに then を呼ぶ。
// 停止か then が失敗したら、全員を reinstate してから投げる。
async function retire(d: Deps, t: task.Task, then: () => Promise<void>, signal?: AbortSignal): Promise<void> {
  const members = t.members();
  try {
    for (const a of members) {
      await d.stopper.retire(a.id, signal);
    }
    // メンバーのあとに止める(先に止めると、メンバーがまた起動しうる)
    await d.launches.stopTask(t.id);
    await then();
  } catch (e) {
    for (const a of members) {
      await d.stopper.reinstate(a.id);
    }
    throw e;
  }
}

// requireClosable は今の未コミット・未 push を調べ、あれば ConflictError を投げる。
async function requireClosable(d: Deps, t: task.Task, signal?: AbortSignal): Promise<void> {
  t.requireClosable(await dirtiness(d, t, signal));
}

// removeWorktree は worktree を消す。止めたあとの requireClosable を通ったか、変更を捨てると決めたあとなので、サブモジュールがあっても消せるよう force で消す。
// ディレクトリがすでに無ければ、残った登録を prune で消す(登録が残るとブランチを消せないため)。
async function removeWorktree(d: Deps, w: task.Worktree, signal?: AbortSignal): Promise<void> {
  if (!(await d.dirs.exists(w.dir, signal))) {
    await d.git.pruneWorktrees(w.repoDir, signal);
    return;
  }
  await d.git.removeWorktree(w.repoDir, w.dir, true, signal);
}
