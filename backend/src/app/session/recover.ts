// 消えたセッションの始め直し。
// Claude Code は古いセッションの記録を消す。消えたセッションは --resume で開けず、メッセージを読まずに終わるので、
// セッション ID を捨てて、それまでのやり取りの要約と、読まれなかったメッセージを新しいセッションに送る。
// Manager と Entry の本体は manager.ts。ここの関数は manager.ts のメソッドから 1 行で呼ばれる。
import * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import { errorText, NotFoundError } from "../../domain/errors";
import * as timeline from "../../domain/timeline/timeline";
import type { Process } from "./cli";
import type { Entry, Internals } from "./manager";
import { noticeOf } from "./rewrite";

// recapText は新しいセッションの最初に渡す文。recap は timeline.recap。これだけに答えた文は、会話に出さない(rewrite.ts の send)。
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

// submit は ev を p に送る。messageID は claude に渡す発言の ID で、初めて送るときだけ渡す(送り直しでは空)。
// セッションが始まるまでは、読まれずに終わったときに送り直せるよう控えておく。
export async function submit(e: Entry, p: Process, ev: timeline.MessageEvent, messageID = ""): Promise<void> {
  // 送った直後に終わっても漏れないよう、送る前に控える
  const held = await e.mu.run(async () => {
    const held = !e.started;
    if (held) e.unread.push(ev);
    return held;
  });
  try {
    await p.sendUser(timeline.prompt(ev), attachment.inlined(ev.attachments ?? []), messageID, ev.messageID);
  } catch (err) {
    if (held) {
      // 送れなかった分は、呼び出し側が溜めたままにするか、利用者が送り直す
      await e.mu.run(async () => {
        e.unread.pop();
      });
    }
    throw err;
  }
}

// restartLost は、セッションの記録が消えていて終わったエージェントを、新しいセッションで始め直す。
// 閉じている途中、アプリの終了中なら起こさない(溜めた分は、次に起動したときに流れる)。
// exited から投げっぱなしにされる。op を取る(stop が待つのは pump の終わりだけなので詰まらない)。
export function restartLost(m: Internals, id: agent.ID, e: Entry): Promise<void> {
  return e.op.run(async () => {
    // 閉じている途中のタスクには、消す記録を増やさない。閉じるのをやめたら、次に送ったときに始め直す
    if (await e.isRetired()) return;
    try {
      await m.requeueLost(id, e);
      if (!m.isClosing()) await m.startAndFlush(id, e);
      return;
    } catch (err) {
      // NotFoundError は、そのあいだにタスクが閉じられたとき
      if (err instanceof NotFoundError) return;
      console.error("消えたセッションを始め直せません", { agent: id.toString(), err: errorText(err) });
    }
    const ev: timeline.ErrorEvent = {
      kind: "error",
      at: m.deps.now(),
      text: "新しい会話を開始できませんでした。次に送信したときに、続きから届けます。",
    };
    try {
      await m.record(id, e, ev);
    } catch (err) {
      console.error("始め直せなかったことを保存できません", { agent: id.toString(), err: errorText(err) });
    }
  });
}

// requeueLost は、セッションの記録が消えていたなら、セッション ID を捨て、要約と読まれなかったメッセージを溜め置きの先頭に積む。
// 失敗したら、次に呼ばれたときにやり直す。op を持って呼ぶ(op.run は呼ばず、中で mu を取る)。
export async function requeueLost(m: Internals, id: agent.ID, e: Entry, signal?: AbortSignal): Promise<void> {
  const { lost, unread } = await e.mu.run(async () => ({ lost: e.lost, unread: [...e.unread] }));
  if (!lost) return;
  const { t, a } = await m.find(id, signal);
  const evs = await m.deps.timeline.list(id, signal);
  const queued = await m.deps.outbox.list(id, signal);
  // 書き直しが済んでいなければ、控えが空でも(セッションの始まりのあとに消えたと分かったときなど)、送り直す分を記録から決める
  const r = timeline.resumption(evs);
  const isQueued = (ev: timeline.Event) => queued.some((q) => timeline.sameMessage(ev, q));
  const waiting =
    r !== undefined && r.rewound
      ? [
          ...noticeOf(m, t, a, r.dropped, queued),
          ...timeline
            .current(evs)
            .filter((ev) => ev.kind === "message")
            .filter((ev) => !isQueued(ev) && [...r.resend, ...unread].some((u) => timeline.sameMessage(ev, u))),
        ]
      : unread;
  // これから届ける分は、要約に入れない
  const pending = [...waiting, ...queued];
  const told = evs.filter((ev) => !pending.some((p) => timeline.sameMessage(ev, p)));
  await m.updateAgent(id, (cur) => cur.withSession(undefined), signal);
  const recap: timeline.MessageEvent = {
    kind: "message",
    at: m.deps.now(),
    role: "user",
    from: timeline.fromApp,
    messageID: m.deps.newMessageID(),
    text: recapText(timeline.recap(told, a.name.toString())),
  };
  await m.deps.outbox.prepend(id, [recap, ...waiting], signal);
  await e.mu.run(async () => {
    e.lost = false;
    e.unread = [];
    const notice: timeline.MessageEvent = {
      kind: "message",
      at: m.deps.now(),
      role: "user",
      from: timeline.fromAppToUser,
      text: timeline.sessionRestarted,
    };
    try {
      await m.recordLocked(id, notice, signal);
    } catch (err) {
      console.error("始め直したことを保存できません", { agent: id.toString(), err: errorText(err) });
    }
  });
}
