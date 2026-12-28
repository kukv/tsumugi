// 発言の書き直し。利用者が自分の発言を書き直すと、その発言の直前までの記憶で再開し、新しい発言を送る。
// 何が残り、どこから再開し、何を送り直すかは domain/timeline の rewrite.ts が記録から決める。
// 記録したあとでアプリが落ちても、次の起動(Manager.startAndFlush)が同じ戻り先で起動し、resume で続きから送る。
// Manager と Entry の本体は manager.ts。ここの関数は manager.ts のメソッドから 1 行で呼ばれる。
import * as agent from "../../domain/agent/agent";
import type * as attachment from "../../domain/attachment/attachment";
import { ConflictError, errorText, ValidationError } from "../../domain/errors";
import { trimSpace } from "../../domain/strings";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import type { Process } from "./cli";
import type { Entry, Internals } from "./manager";

const errRetired = "終了したタスクです";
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

// rewrite は動いていれば止め、戻り先から起動し、書き直しと新しい発言をまとめて記録してから送る。
// 元の発言の添付は引き継ぐ。読めないものがあれば、止める前に ConflictError で断る。添付が無く、文が空なら ValidationError。
// 記録するまでに失敗したら、記録・承認・溜め置きを元のままにして投げる。
// 記録したあとの失敗は投げず、会話にエラーを残す。新しい発言は記録にあり、次に起動したときに届く(投げると、利用者がもう一度送ってしまう)。
export function rewrite(
  m: Internals,
  id: agent.ID,
  e: Entry,
  input: RewriteInput,
  signal?: AbortSignal,
): Promise<Rewritten> {
  return e.op.run(async () => {
    if (await e.isRetired()) throw new ConflictError(errRetired);
    const before = await target(m, id, e, input.messageID, signal);
    if (before.files.length === 0 && trimSpace(input.text) === "") throw new ValidationError(errEmpty);
    await requireReadable(m, id, before.files, signal);
    await e.stop();
    // 止めるあいだに、記録が増えたりセッションの記録が消えていたと分かったりするので、確かめ直す
    const { t, a, evs, resumeAt, files } = await target(m, id, e, input.messageID, signal);

    const withdrawn =
      input.review && a.role === "agent" && timeline.submitsSpec(timeline.vanishing(evs, input.messageID));
    const mark: timeline.RewriteEvent = {
      kind: "rewrite",
      at: m.deps.now(),
      messageID: input.messageID,
      resumeAt: resumeAt || undefined,
    };
    const freshID = m.deps.newMessageID();
    const fresh: timeline.MessageEvent = {
      kind: "message",
      at: m.deps.now(),
      role: "user",
      text: input.text,
      messageID: freshID,
      attachments: files,
    };
    const { restore } = timeline.settle([...evs, mark], await m.deps.outbox.list(id, signal));
    const added = [mark, ...restore, fresh];
    const planned = timeline.resumption([...evs, ...added]);
    const next = withdrawn ? a.withApproval("pending") : a;
    const { p, resumption } = await m.ensureStarted(id, e, t, next, planned, signal);
    try {
      if (withdrawn) await m.updateAgent(id, approvalSet("pending"), signal);
      await m.recordAll(id, e, added, signal);
    } catch (err) {
      await undo(m, id, e, withdrawn ? a.approval : undefined);
      throw err;
    }
    if (resumption !== undefined) await sendAfter(m, id, e, p, resumption, freshID);
    return { withdrawn, attachments: files };
  });
}

// target は、書き直す発言の戻り先と添付を、今の記録から決める。書き直せなければ ConflictError。op を持って呼ぶ。
async function target(
  m: Internals,
  id: agent.ID,
  e: Entry,
  messageID: string,
  signal?: AbortSignal,
): Promise<{
  t: task.Task;
  a: agent.Member;
  evs: readonly timeline.Event[];
  resumeAt: string;
  files: readonly attachment.Attachment[];
}> {
  await m.requeueLost(id, e, signal);
  const { t, a } = await m.find(id, signal);
  t.requireActive();
  const evs = await m.deps.timeline.list(id, signal);
  const s = a.session();
  const resumeAt = timeline.rewritable(evs, s?.toString() ?? "").get(messageID);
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
async function requireReadable(
  m: Internals,
  id: agent.ID,
  files: readonly attachment.Attachment[],
  signal?: AbortSignal,
): Promise<void> {
  const errs: unknown[] = [];
  const bad: string[] = [];
  for (const f of files) {
    try {
      await m.deps.attachments.find(id, f.id, signal);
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
async function undo(m: Internals, id: agent.ID, e: Entry, approval: agent.Approval | undefined): Promise<void> {
  try {
    await e.stop();
    if (approval !== undefined) await m.updateAgent(id, approvalSet(approval));
  } catch (err) {
    console.error("書き直しを元に戻せません", { agent: id.toString(), err: errorText(err) });
  }
}

// sendAfter は記録したあとの送信。失敗したらログと会話に残すだけにする。呼び出しが取り消されても、記録した分は送る。
async function sendAfter(
  m: Internals,
  id: agent.ID,
  e: Entry,
  p: Process,
  r: timeline.Resumption,
  freshID: string,
): Promise<void> {
  try {
    await resume(m, id, e, p, r, freshID);
    return;
  } catch (err) {
    console.error("書き直した発言を送れません", { agent: id.toString(), err: errorText(err) });
  }
  // 戻り先が消えていて終わったときは、このあと始め直して届ける(recover.ts の restartLost)
  if (await e.mu.run(async () => e.lost)) return;
  try {
    await m.record(id, e, { kind: "error", at: m.deps.now(), text: errSend });
  } catch (err) {
    console.error("送れなかったことを保存できません", { agent: id.toString(), err: errorText(err) });
  }
}

// resume は、書き直しの戻り先から起動したばかりの p に、溜め置きを整理してから、取り消しの知らせ、
// 残っている発言と溜め置き(記録の順)、残りの溜め置きを送る。freshID は初めて送る発言の ID(無ければ "")。
// op を持って呼ぶ。失敗したら p を止めてから投げる(動いたままだと、次の送信で残りが送られない)。
export async function resume(
  m: Internals,
  id: agent.ID,
  e: Entry,
  p: Process,
  r: timeline.Resumption,
  freshID: string,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const evs = await m.deps.timeline.list(id, signal);
    const queue = [...timeline.settle(evs, await m.deps.outbox.list(id, signal)).keep];
    await m.deps.outbox.replace(id, queue, signal);
    const { t, a } = await m.find(id, signal);

    const post = (ev: timeline.MessageEvent) => send(m, id, e, p, ev, freshID);
    for (const notice of noticeOf(m, t, a, r.dropped, queue)) await post(notice);
    // 溜め置きの先頭から last までを送る。last を省けば全部
    const flush = async (last?: timeline.MessageEvent) => {
      for (let q = queue.shift(); q !== undefined; q = queue.shift()) {
        await post(q);
        await m.deps.outbox.drop(id, 1, signal);
        if (last !== undefined && timeline.sameMessage(last, q)) return;
      }
    };
    for (const ev of r.resend) {
      if (queue.some((q) => timeline.sameMessage(q, ev))) await flush(ev);
      else await post(ev);
    }
    await flush();
  } catch (err) {
    await e.stop();
    throw err;
  }
}

// send は、知らせ、送り直す発言、溜め置きの文を 1 件送る。freshID は初めて送る発言の ID(無ければ "")。op を持って呼ぶ。
// 会話に出ない知らせ(書き直しの知らせと、始め直しの要約)なら、それだけに答えた文を画面から外せるよう、送る前に ID を記録する。
// 記録できなくても送る(答えた文が画面に出るだけ)。
export async function send(
  m: Internals,
  id: agent.ID,
  e: Entry,
  p: Process,
  ev: timeline.MessageEvent,
  freshID = "",
): Promise<void> {
  const notice = timeline.isUnseenNotice(ev);
  if (notice) {
    const sent: timeline.NoticeSentEvent = { kind: "notice_sent", at: m.deps.now(), messageID: ev.messageID };
    try {
      await m.record(id, e, sent);
    } catch (err) {
      console.error("会話に出ない知らせを送ることを保存できません", { agent: id.toString(), err: errorText(err) });
    }
  }
  await m.advance(id, e);
  await e.submit(p, ev, notice || ev.messageID === freshID ? ev.messageID : undefined);
}

// noticeOf は、取り消したことをエージェントに伝える知らせを返す。伝えることが無ければ空。文は会話に記録しない。
// queued(溜め置き)にある文はあとで届くので、知らせに入れない。
export function noticeOf(
  m: Internals,
  t: task.Task,
  a: agent.Member,
  dropped: readonly timeline.Event[],
  queued: readonly timeline.MessageEvent[],
): readonly timeline.MessageEvent[] {
  const gone = dropped.filter((ev) => !queued.some((q) => timeline.sameMessage(ev, q)));
  if (!timeline.needsNotice(gone)) return [];
  const parts = [
    "利用者が前の発言を書き直したので、その発言より後のやり取りは取り消されました。\n" +
      "その間に変えたファイル、コミット、PR は元に戻っていません。今のファイルと git の状態を見て確かめてください。",
  ];
  if (a.role === "agent" && a.approval !== "approved" && timeline.submitsSpec(gone)) {
    parts.push("spec の承認は取り消されました。実装に入る前に、ws_spec で送り直してください。");
  }
  if (a.role === "lead" && t.agents.length > 0) {
    const lines = t.agents.map((it) => {
      const br = it.branch === undefined ? "ブランチなし" : `ブランチ ${it.branch.toString()}`;
      return `- ${it.name.toString()}（リポ ${it.repo.toString()}、${br}、${m.status(it.id)}）`;
    });
    parts.push(`## 今いるエージェント（もう一度作らないでください）\n${lines.join("\n")}`);
  }
  const received = timeline.received(gone);
  if (received !== "") parts.push(`## その間に届いていた文\n${received}`);
  parts.push("これには返事をせず、このあとに届くメッセージに答えてください。");
  return [
    {
      kind: "message",
      at: m.deps.now(),
      role: "user",
      from: timeline.fromApp,
      messageID: m.deps.newMessageID(),
      text: parts.join("\n\n"),
    },
  ];
}
