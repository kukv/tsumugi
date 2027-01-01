// 作業の終わったエージェントを閉じる(closeAgent)のと、開き直す(reopenAgent)の本体。
// パッケージの中の関数。Service のメソッドからだけ、mu の中で呼ぶ。
import type * as agent from "../../domain/agent/agent";
import { ConflictError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as task from "../../domain/task/task";
import type { Deps } from "./deps";

const agentBusy = "作業中か対応待ちのエージェントはクローズできません";
// 断る理由に並べるファイルの数の上限。
const maxListed = 20;

// closeAgent は id のエージェントを止め、閉じて保存し、TaskChanged を発行して true を返す。もう閉じていれば何もせずに false を返す。
// worktree もブランチも記録も消さない。
// busyToo が偽なら(リードの依頼)、未コミットの変更があるエージェントと、作業中か返事待ちのエージェントは止めずに ConflictError を投げる
// (未コミットの変更が残ると自動で消せないので、閉じる前に片付けさせる)。
// 止めたままにして、以後の送信を断る。途中で失敗したら、reinstate してから投げる。
export async function closeAgent(d: Deps, id: agent.ID, busyToo: boolean, signal?: AbortSignal): Promise<boolean> {
  const t = await d.tasks.findByAgent(id, signal);
  if (task.isAgentClosed(t, id)) return false;
  if (!busyToo) await requireCommitted(d, t.agent(id).worktree, signal);
  try {
    if (busyToo) await d.stopper.retire(id, signal);
    else if (!(await d.stopper.retireIdle(id, signal))) throw new ConflictError(agentBusy);
    await d.tasks.update(t.id, (cur) => task.closeAgent(cur, id, d.now()), signal);
  } catch (e) {
    await d.stopper.reinstate(id);
    throw e;
  }
  d.publisher.publish({ type: "TaskChanged", task: t.id });
  return true;
}

// requireCommitted は worktree に未コミットの変更があれば、ファイル名を添えた ConflictError を投げる。worktree が無ければ何もしない。
async function requireCommitted(d: Deps, worktree: fspath.Abs, signal?: AbortSignal): Promise<void> {
  if (!(await d.dirs.exists(worktree, signal))) return;
  const { uncommitted } = await d.git.dirtiness(worktree, signal);
  if (uncommitted.length === 0) return;
  const more = uncommitted.length > maxListed ? ` ほか ${uncommitted.length - maxListed} 個` : "";
  const files = uncommitted.slice(0, maxListed).join("、") + more;
  throw new ConflictError(
    `未コミットの変更があるエージェントはクローズできません（${files}）。コミットするか片付けさせてから、もう一度クローズしてください`,
  );
}

// reopenAgent は id のエージェントを開き直して保存し、また送れるようにして TaskChanged を発行し、true を返す。閉じていなければ何もせずに false を返す。
// worktree が無ければ(削除が途中で失敗したときなど)ConflictError。エージェントは起こさない(次に送ったときに、同じ worktree で会話の続きから起動する)。
export async function reopenAgent(d: Deps, id: agent.ID, signal?: AbortSignal): Promise<boolean> {
  const t = await d.tasks.findByAgent(id, signal);
  if (!task.isAgentClosed(t, id)) return false;
  if (!(await d.dirs.exists(t.agent(id).worktree, signal))) {
    throw new ConflictError("worktree が無いエージェントは再開できません。削除してください");
  }
  await d.tasks.update(t.id, (cur) => task.reopenAgent(cur, id), signal);
  await d.stopper.reinstate(id);
  d.publisher.publish({ type: "TaskChanged", task: t.id });
  return true;
}
