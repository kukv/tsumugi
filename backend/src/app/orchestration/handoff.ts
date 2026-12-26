// Service.queueHandoff の本体。
// パッケージの中の関数。Service のメソッドからだけ呼ぶ。
import { ConflictError } from "../../domain/errors";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import { type Deps, members, userMessage } from "./service";
import { membersText } from "./tools";

const notMigrated = "ソロから移したばかりのタスク（リードと、エージェント 1 体）ではないので、引き継げません";

// handoffText はソロから移したタスクのリードへの引き継ぎ。name はエージェント名、ms は membersText、digest は timeline.digest。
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

// noticeText はソロから移したときに元のエージェントへ届ける知らせ。
// resume では新しい役割の指示が効かないので、ws_msg で報告することをこれで伝える。
const noticeText =
  "このタスクにオーケストレーターが付きました。これからの指示はオーケストレーターから届きます。" +
  "報告と質問は `ws_msg`（宛先 `lead`）で送ってください。今の作業は、そのまま続けてください。";

// queueHandoff はソロから移したタスク t(エージェントは元のソロの 1 体)で、① 元のエージェントへの知らせと、
// ② リードへの引き継ぎを、この順に溜める(enqueue)。どちらも起動しない。次に起動したとき、新しく送るメッセージより先に流れる。
// 失敗したら、そのまま投げる(① を溜めたあとで ② に失敗しても、① は取り消さない)。
// 移したばかりのタスク(リードがいて、エージェントは 1 体)でなければ、何も溜めずに ConflictError を投げる。
export async function queueHandoff(d: Deps, t: task.Task, signal?: AbortSignal): Promise<void> {
  // リードは orchestratorIfAny を通して読む(ソロなら ok が false)
  const o = t.orchestratorIfAny();
  const ms = members(d, t);
  const m = ms[0];
  if (!o.ok || ms.length !== 1 || m === undefined) {
    throw new ConflictError(notMigrated);
  }
  const a = m.agent;
  await d.sessions.enqueue(a.id, userMessage(d, timeline.fromApp, "", noticeText), signal);
  const evs = await d.timeline.list(a.id, signal);
  const text = handoffText(a.name.toString(), membersText(ms), timeline.digest(evs, a.name.toString()));
  await d.sessions.enqueue(o.value.id, userMessage(d, timeline.fromApp, "", text), signal);
}
