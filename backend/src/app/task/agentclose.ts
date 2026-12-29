// 作業の終わったエージェントを閉じる(closeAgent)のと、開き直す(reopenAgent)の本体。
// パッケージの中の関数。Service のメソッドからだけ、mu の中で呼ぶ。
import type * as agent from "../../domain/agent/agent";
import { ConflictError } from "../../domain/errors";
import * as task from "../../domain/task/task";
import type { Deps } from "./deps";

const agentBusy = "作業中か対応待ちのエージェントはクローズできません";

// closeAgent は id のエージェントを止め、閉じて保存し、TaskChanged を発行して true を返す。もう閉じていれば何もせずに false を返す。
// worktree もブランチも記録も消さないので、未コミット・未 push があってもよい。
// busyToo が偽なら、作業中か返事待ちのエージェントは止めずに ConflictError を投げる。
// 止めたままにして、以後の送信を断る。途中で失敗したら、reinstate してから投げる。
export async function closeAgent(d: Deps, id: agent.ID, busyToo: boolean, signal?: AbortSignal): Promise<boolean> {
  const t = await d.tasks.findByAgent(id, signal);
  if (task.isAgentClosed(t, id)) return false;
  try {
    if (busyToo) await d.stopper.retire(id, signal);
    else if (!(await d.stopper.retireIdle(id, signal))) throw new ConflictError(agentBusy);
    await d.tasks.update(t.id, (cur) => task.closeAgent(cur, id), signal);
  } catch (e) {
    await d.stopper.reinstate(id);
    throw e;
  }
  d.publisher.publish({ type: "TaskChanged", task: t.id });
  return true;
}

// reopenAgent は id のエージェントを開き直して保存し、また送れるようにして TaskChanged を発行し、true を返す。閉じていなければ何もせずに false を返す。
// エージェントは起こさない(次に送ったときに、同じ worktree で会話の続きから起動する)。
export async function reopenAgent(d: Deps, id: agent.ID, signal?: AbortSignal): Promise<boolean> {
  const t = await d.tasks.findByAgent(id, signal);
  if (!task.isAgentClosed(t, id)) return false;
  await d.tasks.update(t.id, (cur) => task.reopenAgent(cur, id), signal);
  await d.stopper.reinstate(id);
  d.publisher.publish({ type: "TaskChanged", task: t.id });
  return true;
}
