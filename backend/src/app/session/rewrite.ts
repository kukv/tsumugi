// 発言の書き直し。利用者が自分の発言を書き直すと、その発言の直前までの記憶で再開し、新しい発言を送る。
// 何が残り、どこから再開し、何を送り直すかは domain/timeline の rewrite.ts が記録から決める。
// 記録したあとでアプリが落ちても、次の起動(Courier.startAndFlush)が同じ戻り先で起動し、resume で続きから送る。
import type * as agent from "../../domain/agent/agent";
import type * as attachment from "../../domain/attachment/attachment";
import { ConflictError, errorText, ValidationError } from "../../domain/errors";
import { trimSpace } from "../../domain/strings";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import type { Process } from "./cli";
import type { Courier } from "./courier";
import type { Deps } from "./deps";
import type { Journal } from "./journal";
import type { Runner } from "./runner";

const errNotRewritable = "この発言は編集できません";
const errCompacted = "会話が圧縮されたので、この発言は編集できません";
const errEmpty = "本文が空です。送る文を書いてください";
const errSend = "メッセージを送信できませんでした。次に送信したときに届けます。";

// RewriteInput は書き直しの入力。review はワークスペースが spec の承認を求めるか。
export type RewriteInput = {
  readonly messageID: string;
  readonly text: string;
  readonly review: boolean;
};

// Rewritten は書き直しの結果。withdrawn は、消えた範囲で求めた spec の承認を取り下げた(承認待ちに戻した)か。
export type Rewritten = {
  readonly withdrawn: boolean;
  // 元の発言から引き継いだ添付。
  readonly attachments: readonly attachment.Attachment[];
};

// Parts は書き直すエージェントの部品。
export type Parts = {
  readonly deps: Deps;
  readonly journal: Journal;
  readonly runner: Runner;
  readonly courier: Courier;
};

// rewrite は動いていれば止め、戻り先から起動し、書き直しと新しい発言をまとめて記録してから送る。
// 元の発言の添付は引き継ぐ。読めないものがあれば、止める前に ConflictError で断る。添付が無く、文が空なら ValidationError。
// 記録するまでに失敗したら、記録・承認・溜め置きを元のままにして投げる。
// 記録したあとの失敗は投げず、会話にエラーを残す。新しい発言は記録にあり、次に起動したときに届く(投げると、利用者がもう一度送ってしまう)。
// Session が op を持って、閉じている途中でないことを確かめてから呼ぶ。
export async function rewrite(s: Parts, input: RewriteInput, signal?: AbortSignal): Promise<Rewritten> {
  const before = await target(s, input.messageID, signal);
  if (before.files.length === 0 && trimSpace(input.text) === "") throw new ValidationError(errEmpty);
  await requireReadable(s, before.files, signal);
  await s.runner.stop();
  // 止めるあいだに、記録が増えたりセッションの記録が消えていたと分かったりするので、確かめ直す
  const { t, a, evs, resumeAt, files } = await target(s, input.messageID, signal);

  const withdrawn =
    input.review && a.role === "agent" && timeline.submitsSpec(timeline.vanishing(evs, input.messageID));
  const mark: timeline.RewriteEvent = {
    kind: "rewrite",
    at: s.deps.now(),
    messageID: input.messageID,
    resumeAt: resumeAt || undefined,
  };
  const freshID = s.deps.newMessageID();
  const fresh: timeline.MessageEvent = {
    kind: "message",
    at: s.deps.now(),
    role: "user",
    text: input.text,
    messageID: freshID,
    attachments: files,
  };
  const { restore } = timeline.settle([...evs, mark], await s.deps.outbox.list(s.journal.id, signal));
  const added = [mark, ...restore, fresh];
  const planned = timeline.resumption([...evs, ...added]);
  const next = withdrawn ? a.withApproval("pending") : a;
  const { p, resumption } = await s.runner.ensureStarted(t, next, planned, signal);
  try {
    if (withdrawn) await s.journal.updateAgent(approvalSet("pending"), signal);
    await s.journal.recordAll(added, signal);
  } catch (err) {
    await undo(s, withdrawn ? a.approval : undefined);
    throw err;
  }
  if (resumption !== undefined) await sendAfter(s, p, resumption, freshID);
  return { withdrawn, attachments: files };
}

// target は、書き直す発言の戻り先と添付を、今の記録から決める。書き直せなければ ConflictError。op を持って呼ぶ。
async function target(
  s: Parts,
  messageID: string,
  signal?: AbortSignal,
): Promise<{
  t: task.Task;
  a: agent.Member;
  evs: readonly timeline.Event[];
  resumeAt: string;
  files: readonly attachment.Attachment[];
}> {
  await s.courier.requeueLost(signal);
  const { t, a } = await s.journal.find(signal);
  task.requireReachable(t, s.journal.id);
  const evs = await s.deps.timeline.list(s.journal.id, signal);
  const session = a.session();
  const resumeAt = timeline.rewritable(evs, session?.toString() ?? "").get(messageID);
  if (resumeAt === undefined)
    throw new ConflictError(timeline.beforeCompaction(evs, messageID) ? errCompacted : errNotRewritable);
  // 消える記録の先頭が、書き直す発言
  const [own] = timeline.vanishing(evs, messageID);
  const files = own?.kind === "message" ? (own.attachments ?? []) : [];
  return { t, a, evs, resumeAt, files };
}

// requireReadable は添付のコピーが全部読めることを確かめる。読めないものがあれば、名前を挙げた ConflictError。
// 送信(sendUser)は読めない画像を黙って除くので、ここで断って利用者に知らせる。
// NotFoundError やファイルの読み書きのエラーを素通しすると、どの添付のせいかが画面に出ないので包む。
async function requireReadable(s: Parts, files: readonly attachment.Attachment[], signal?: AbortSignal): Promise<void> {
  const errs: unknown[] = [];
  const bad: string[] = [];
  for (const f of files) {
    try {
      await s.deps.attachments.find(s.journal.id, f.id, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      errs.push(err);
      bad.push(f.name.toString());
    }
  }
  if (bad.length === 0) return;
  throw new ConflictError(`添付ファイル（${bad.join("、")}）を読めないので、送信できません`, {
    cause: new AggregateError(errs),
  });
}

// approvalSet は、エージェントの承認の状態を approval にする関数を返す。リードは承認を持たないので変えない。
function approvalSet(approval: agent.Approval): (cur: agent.Member) => agent.Member {
  return (cur) => (cur.role === "agent" ? cur.withApproval(approval) : cur);
}

// undo は、記録できなかった書き直しで起動したプロセスを止め、変えた承認を戻す。
// 止めないと、残っているやり取りを忘れたプロセスに、次のメッセージを送ってしまう。
async function undo(s: Parts, approval: agent.Approval | undefined): Promise<void> {
  try {
    await s.runner.stop();
    if (approval !== undefined) await s.journal.updateAgent(approvalSet(approval));
  } catch (err) {
    console.error("書き直しを元に戻せません", { agent: s.journal.id.toString(), err: errorText(err) });
  }
}

// sendAfter は記録したあとの送信。失敗したらログと会話に残すだけにする。呼び出しが取り消されても、記録した分は送る。
async function sendAfter(s: Parts, p: Process, r: timeline.Resumption, freshID: string): Promise<void> {
  try {
    await s.courier.resume(p, r, freshID);
    return;
  } catch (err) {
    console.error("書き直した発言を送れません", { agent: s.journal.id.toString(), err: errorText(err) });
  }
  // 戻り先が消えていて終わったときは、このあと始め直して届ける(session.ts の restartLost)
  if (await s.runner.isLost()) return;
  try {
    await s.journal.record({ kind: "error", at: s.deps.now(), text: errSend });
  } catch (err) {
    console.error("送れなかったことを保存できません", { agent: s.journal.id.toString(), err: errorText(err) });
  }
}
