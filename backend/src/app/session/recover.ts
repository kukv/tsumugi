// 消えたセッションを始め直す用意。
// Claude Code は古いセッションの記録を消す。消えたセッションは --resume で開けず、メッセージを読まずに終わるので、
// セッション ID を捨てて、それまでのやり取りの要約と、読まれなかったメッセージを新しいセッションに送る。
// 終わったのを受けて起こし直すのは session.ts の restartLost。
import { errorText } from "../../domain/errors";
import * as timeline from "../../domain/timeline/timeline";
import type { Deps } from "./deps";
import type { Journal } from "./journal";
import { noticeOf, type StatusOf } from "./notice";
import type { Runner } from "./runner";

// recapText は新しいセッションの最初に渡す文。recap は timeline.recap。これだけに答えた文は、会話に出さない(courier.ts の send)。
function recapText(recap: string): string {
  return (
    "前の会話の記録が消えていたので、新しい会話で始め直しました。" +
    "下は、前の会話でのあなたのやり取りです（メッセージの本文だけ。調べた内容や道具の結果は入っていません）。" +
    "要ることは、今のファイルと git の状態を見て確かめてください。\n" +
    "\n" +
    "## これまでのやり取り\n" +
    recap +
    "\n" +
    "\n" +
    "これには返事をせず、このあとに届くメッセージに答えてください。"
  );
}

// requeueLost は、セッションの記録が消えていたなら、セッション ID を捨て、要約と読まれなかったメッセージを溜め置きの先頭に積む。
// 失敗したら、次に呼ばれたときにやり直す。op を持って呼ぶ(op.run は呼ばず、中で mu を取る)。
export async function requeueLost(
  d: Deps,
  statusOf: StatusOf,
  journal: Journal,
  runner: Runner,
  signal?: AbortSignal,
): Promise<void> {
  const { id } = journal;
  const unread = await runner.lostMessages();
  if (unread === undefined) return;
  const { t, a } = await journal.find(signal);
  const evs = await d.timeline.list(id, signal);
  const queued = await d.outbox.list(id, signal);
  // 書き直しが済んでいなければ、控えが空でも(セッションの始まりのあとに消えたと分かったときなど)、送り直す分を記録から決める
  const r = timeline.resumption(evs);
  const isQueued = (ev: timeline.Event) => queued.some((q) => timeline.sameMessage(ev, q));
  const waiting =
    r !== undefined && r.rewound
      ? [
          ...noticeOf(d, statusOf, t, a, r.dropped, queued),
          ...timeline
            .current(evs)
            .filter((ev) => ev.kind === "message")
            .filter((ev) => !isQueued(ev) && [...r.resend, ...unread].some((u) => timeline.sameMessage(ev, u))),
        ]
      : unread;
  // これから届ける分は、要約に入れない
  const pending = [...waiting, ...queued];
  const told = evs.filter((ev) => !pending.some((p) => timeline.sameMessage(ev, p)));
  await journal.updateAgent((cur) => cur.withSession(undefined), signal);
  const recap: timeline.MessageEvent = {
    kind: "message",
    at: d.now(),
    role: "user",
    from: timeline.fromApp,
    messageID: d.newMessageID(),
    text: recapText(timeline.recap(told, a.name.toString())),
  };
  await d.outbox.prepend(id, [recap, ...waiting], signal);
  await journal.mu.run(async () => {
    runner.recovered();
    const notice: timeline.MessageEvent = {
      kind: "message",
      at: d.now(),
      role: "user",
      from: timeline.fromAppToUser,
      text: timeline.sessionRestarted(a.choice.ai),
    };
    try {
      await journal.recordLocked(notice, signal);
    } catch (err) {
      console.error("始め直したことを保存できません", { agent: id.toString(), err: errorText(err) });
    }
  });
}
