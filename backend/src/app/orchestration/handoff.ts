// Service.handoff の本体と HandoffError(Go の internal/app/orchestration/handoff.go に当たる)。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。
import * as agent from "../../domain/agent/agent";
import { ConflictError } from "../../domain/errors";
import { trimSpace } from "../../domain/strings";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import { isQueued } from "../session/errors";
import { type Deps, members, userMessage } from "./service";
import { membersText } from "./tools";

const notPromoted = "昇格したばかりのタスク（オーケストレーターと、エージェント 1 体）ではないので、引き継げません";

// handoffText は昇格したオーケストレーターへの引き継ぎ。name はエージェント名、ms は membersText、digest は timeline.digest。
function handoffText(name: string, ms: string, digest: string): string {
  return (
    `このタスクは、ソロ（利用者とエージェント ${name} の直接の会話）から、オーケストレーターのいるタスクになりました。` +
    `${name} はそのまま動いていて、あなたの配下に入ります。${name} への指示は \`ws_msg\` で送ってください（\`ws_spawn\` で作り直さない）。\n` +
    "\n" +
    "## 今のエージェント（ws_ls の結果）\n" +
    `${ms}\n` +
    "\n" +
    `## これまでの利用者と ${name} の会話（メッセージの本文だけ）\n` +
    `${digest}\n` +
    "\n" +
    "利用者の指示を待ってください。"
  );
}

// noticeText は昇格したときに今のエージェントへ届ける知らせ。
// resume では新しい役割の指示が効かないので、ws_msg で報告することをこれで伝える。
const noticeText =
  "このタスクにオーケストレーターが付きました。これからの指示はオーケストレーターから届きます。" +
  "報告と質問は `ws_msg`（宛先 `orchestrator`）で送ってください。今の作業は、そのまま続けてください。";

// errText はログに残すエラーの文(Go の err.Error())。
function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// HandoffError は、昇格のあとで what を渡せなかったこと。昇格は取り消さないので、オーケストレーターの会話で続けるよう伝える。
// message はログ向けに原因までを含み、画面に出す文は userMessage()。
// Go の errors.Is で ErrConflict と Cause のどちらにも一致するのは、ConflictError の子で cause に元のエラーを持つことで表す。
export class HandoffError extends ConflictError {
  readonly what: string;

  constructor(what: string, cause: unknown) {
    super(`${handoffUserMessage(what)}: ${errText(cause)}`, { cause });
    this.what = what;
  }

  // userMessage は利用者に見せる文(原因は含めない)。
  userMessage(): string {
    return handoffUserMessage(this.what);
  }
}

function handoffUserMessage(what: string): string {
  return `オーケストレーターは付きましたが、${what}を渡せませんでした。オーケストレーターの会話で、続きを指示してください`;
}

// handoff は昇格したタスク t(エージェントは元のソロの 1 体)で、① 今のエージェントへの知らせ、
// ② オーケストレーターへの引き継ぎ(ここでオーケストレーターが起動する)、③ 最初の指示 firstMessage(空白だけなら送らない)の順に届ける。
//
// 昇格は取り消さないので、届けられなくても昇格したことは変わらない。
// ① の失敗はログだけにする。② が溜まっただけ(QueuedError)なら、次に起動したとき、それまでに溜まっていた分に続けて、新しく送るメッセージより先に流れるので成功にする。
// (③ の send は、記録したあとの失敗も QueuedError で包まずに投げるので、失敗は常にここへ来る。)
// それ以外で ② か ③ を届けられなかったら、オーケストレーターの会話で続けるよう伝える HandoffError を投げる
// (② が届かなければ ③ は送らず、利用者が書き直せるよう「引き継ぎと最初の指示」を渡せなかったと伝える。
// 要約の無いまま利用者の文だけが届くのを防ぐ)。
// 昇格したタスク(オーケストレーターがいて、エージェントは 1 体)でなければ、誰にも届けずに ConflictError を投げる。
export async function handoff(d: Deps, t: task.Task, firstMessage: string, signal?: AbortSignal): Promise<void> {
  // オーケストレーターは orchestratorIfAny を通して読む(ソロなら ok が false)
  const o = t.orchestratorIfAny();
  const a = t.agents[0];
  if (!o.ok || t.agents.length !== 1 || a === undefined) {
    throw new ConflictError(notPromoted);
  }
  const hasFirst = trimSpace(firstMessage) !== "";
  const what = hasFirst ? "引き継ぎと最初の指示" : "引き継ぎ";
  // 一覧の状態は、知らせで変わる前のものを載せる
  const ms = members(d, t);
  await notify(d, a, d.sessions.status(a.id), signal);

  let text: string;
  try {
    const evs = await d.timeline.list(a.id, signal);
    text = handoffText(a.name.toString(), membersText(ms), timeline.digest(evs, a.name.toString()));
    await delivered(d.sessions.deliver(o.value.id, userMessage(d, timeline.fromApp, "", text), signal));
  } catch (e) {
    throw new HandoffError(what, e);
  }
  if (!hasFirst) {
    return;
  }
  try {
    await d.sessions.send(o.value.id, firstMessage, signal);
  } catch (e) {
    throw new HandoffError("最初の指示", e);
  }
}

// notify は今のエージェント a に昇格を知らせる。停止中なら起こさずに溜め、そうでなければ流す
// (作業中ならそのターンの中で受け取られる)。
// 届けられなくてもログに残すだけにする(オーケストレーターからの ws_msg には「［orchestrator より］」が付くので、相手は分かる)。
async function notify(d: Deps, a: agent.Agent, st: agent.Status, signal?: AbortSignal): Promise<void> {
  const ev = userMessage(d, timeline.fromApp, "", noticeText);
  const sent = agent.isStopped(st) ? d.sessions.enqueue(a.id, ev, signal) : d.sessions.deliver(a.id, ev, signal);
  try {
    await delivered(sent);
  } catch (e) {
    console.error("昇格したことをエージェントに知らせられません", { agent: a.id.toString(), err: errText(e) });
  }
}

// delivered は、溜まっただけ(QueuedError。次に起動したとき、溜まっていた分に続けて、新しく送るメッセージより先に流れる)を
// 届いたものとみなし、それ以外のエラーを投げ直す。
async function delivered(p: Promise<void>): Promise<void> {
  try {
    await p;
  } catch (e) {
    // 業務上の分岐: 溜めてあれば送り直す必要はない
    if (isQueued(e)) return;
    throw e;
  }
}
