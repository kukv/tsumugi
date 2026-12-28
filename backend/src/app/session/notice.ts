// 発言の書き直しで取り消したことを、エージェントに伝える知らせの文。
import type * as agent from "../../domain/agent/agent";
import type * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import type { Deps } from "./deps";

// StatusOf はエージェントの今の状態を返す(登録簿の Manager)。
export type StatusOf = (id: agent.ID) => agent.Status;

// noticeOf は、取り消したことをエージェントに伝える知らせを返す。伝えることが無ければ空。文は会話に記録しない。
// queued(溜め置き)にある文はあとで届くので、知らせに入れない。
export function noticeOf(
  d: Deps,
  statusOf: StatusOf,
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
      return `- ${it.name.toString()}（リポ ${it.repo.toString()}、${br}、${statusOf(it.id)}）`;
    });
    parts.push(`## 今いるエージェント（もう一度作らないでください）\n${lines.join("\n")}`);
  }
  const received = timeline.received(gone);
  if (received !== "") parts.push(`## その間に届いていた文\n${received}`);
  parts.push("これには返事をせず、このあとに届くメッセージに答えてください。");
  return [
    {
      kind: "message",
      at: d.now(),
      role: "user",
      from: timeline.fromApp,
      messageID: d.newMessageID(),
      text: parts.join("\n\n"),
    },
  ];
}
