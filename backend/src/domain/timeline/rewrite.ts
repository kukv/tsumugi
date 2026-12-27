// 発言の書き直しの規則。何が残り、どこから再開し、何を送り直すかを、記録の並びだけから決める。
import type { Maybe } from "../maybe";
import * as event from "./event";

// 書き直しのあと、まだ済んでいない再開。
export type Resumption = {
  // 再開する戻り先。"" は新しいセッションで始める。
  readonly resumeAt: string;
  // 戻り先より後にあって、もう残っていない記録(前の書き直しで消えた分も入る)。エージェントは覚えていない。
  readonly dropped: readonly event.Event[];
  // 残っている発言のうち、戻り先までに読まれたと言い切れないもの。古い順。
  readonly resend: readonly event.Event[];
};

// current は記録の順に、書き直した発言から書き直しの記録までを除く。
export function current(events: readonly event.Event[]): readonly event.Event[] {
  if (!events.some((ev) => event.isRewrite(ev.kind))) return events;
  return keptIndexes(events).flatMap((i) => events[i] ?? []);
}

// rewritable は書き直せる発言の ID → 戻り先("" は新しいセッション)を返す。
// events は保存したままの並び、session は今のセッション ID(無ければ "")。
// 戻り先は、発言より前にある今のセッションの最後の記録。無ければ、エージェントがまだ何もしていないときだけ新しいセッションで始める。
export function rewritable(events: readonly event.Event[], session: string): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  let running = "";
  let point = "";
  let acted = false;
  for (const ev of current(events)) {
    if (event.isSession(ev.kind)) running = ev.sessionID;
    if (isAct(ev)) acted = true;
    if (isPoint(ev) && session !== "" && running === session) point = ev.messageID;
    if (isOwn(ev) && ev.messageID !== "" && (point !== "" || !acted)) out.set(ev.messageID, point);
  }
  return out;
}

// resumption は、最後の書き直しがまだ済んでいないときだけ ok。
// 済んだとみなすのは、そのあとに、エージェントの応答か道具の記録の ID か、始め直しの知らせがあるとき。
// セッションの始まりとエラーでは済まない(claude の側に、切った先が書かれたとは限らない)。
export function resumption(events: readonly event.Event[]): Maybe<Resumption> {
  const at = events.findLastIndex((ev) => event.isRewrite(ev.kind));
  const last = events[at];
  if (last === undefined || events.slice(at + 1).some((ev) => isPoint(ev) || isNotice(ev))) return { ok: false };
  const unread = unreadIndexes(events);
  return {
    ok: true,
    value: {
      resumeAt: last.resumeAt,
      dropped: droppedAt(events, at),
      resend: events.filter((_, i) => unread.has(i)),
    },
  };
}

// needsNotice は、取り消したことをエージェントに知らせるべきかを返す。消えた分に、道具の呼び出しか、ほかの相手から届いた文があるとき。
export function needsNotice(dropped: readonly event.Event[]): boolean {
  return dropped.some((ev) => event.isToolUse(ev.kind) || isReceived(ev));
}

// isOwn は、利用者がその会話の相手に書いた発言かを返す。
export function isOwn(ev: event.Event): boolean {
  return event.isMessage(ev.kind) && event.isUser(ev.role) && ev.from === "" && ev.to === "";
}

// isReceived は、ほかの相手(リードやエージェント)から届いた文か、利用者がほかの相手に書いた発言の写しかを返す。
export function isReceived(ev: event.Event): boolean {
  return (
    event.isMessage(ev.kind) &&
    event.isUser(ev.role) &&
    ev.from !== event.fromApp &&
    ev.from !== event.fromAppToUser &&
    !isOwn(ev)
  );
}

// エージェントがしたこと(応答か道具の呼び出し)か。
function isAct(ev: event.Event): boolean {
  return event.isToolUse(ev.kind) || (event.isMessage(ev.kind) && event.isAssistant(ev.role));
}

// 戻り先にできる記録か。サブエージェントのものと古い記録は ID が無い。
function isPoint(ev: event.Event): boolean {
  return ev.messageID !== "" && (isAct(ev) || event.isToolResult(ev.kind));
}

// 利用者に向けたアプリからの知らせ(始め直し)か。
function isNotice(ev: event.Event): boolean {
  return event.isMessage(ev.kind) && ev.from === event.fromAppToUser;
}

// kept(残っている記録の位置)から、書き直した発言より後を外す。
function cut(events: readonly event.Event[], kept: number[], rewrite: event.Event): void {
  const from = kept.findLastIndex((i) => {
    const ev = events[i];
    return ev !== undefined && isOwn(ev) && ev.messageID === rewrite.messageID;
  });
  if (from >= 0) kept.length = from;
}

function keptIndexes(events: readonly event.Event[]): readonly number[] {
  const kept: number[] = [];
  events.forEach((ev, i) => {
    if (event.isRewrite(ev.kind)) cut(events, kept, ev);
    else kept.push(i);
  });
  return kept;
}

// 位置 at の書き直しの戻り先の位置。新しいセッションなら -1。
function pointIndex(events: readonly event.Event[], at: number): number {
  const id = events[at]?.resumeAt ?? "";
  return id === "" ? -1 : events.slice(0, at).findLastIndex((ev) => isPoint(ev) && ev.messageID === id);
}

// 位置 at の書き直しで、戻り先より後にあって残っていない記録。
function droppedAt(events: readonly event.Event[], at: number): readonly event.Event[] {
  const kept = new Set(keptIndexes(events.slice(0, at + 1)));
  const point = pointIndex(events, at);
  return events.filter((ev, i) => i > point && i < at && !kept.has(i) && !event.isRewrite(ev.kind));
}

// unreadIndexes は、残っている発言のうち、読まれたと言い切れないものの位置を返す。迷ったら読まれていないとする。
//
// 作業中に送った発言は道具の区切りで読まれるので、発言 → 区切り(道具の結果かターンの終わり)→ エージェントがしたこと、の順に並んだら読まれている。
// 前の発言が全部読まれていて、ターンも動いていないときに送った発言は、区切りが無くても次にエージェントがしたことで読まれている。
// 書き直しのあとは戻り先までの記憶に戻るので、戻り先より後で読まれた発言は、読まれていないに戻す。
// 書き直しと始め直しのあとは、記録に残らない知らせや要約を先に読むことがあるので、そのときはターンが動いているとみなす。
function unreadIndexes(events: readonly event.Event[]): ReadonlySet<number> {
  const kept: number[] = [];
  const readAt = new Map<number, number>(); // 読まれた発言の位置 → 読まれたと分かった記録の位置
  let waiting = new Map<number, boolean>(); // まだ読まれていない発言の位置 → 区切りを過ぎたか
  let busy = false;

  events.forEach((ev, i) => {
    if (event.isRewrite(ev.kind)) {
      cut(events, kept, ev);
      const point = pointIndex(events, i);
      const unread = kept.filter((k) => {
        const m = events[k];
        return m !== undefined && isSent(m) && (readAt.get(k) ?? Infinity) > point;
      });
      for (const k of unread) readAt.delete(k);
      waiting = new Map(unread.map((k) => [k, false]));
      busy = needsNotice(droppedAt(events, i));
      return;
    }
    kept.push(i);
    if (isNotice(ev)) {
      waiting = new Map([...waiting.keys()].map((k) => [k, false]));
      busy = true;
    } else if (isSent(ev)) {
      waiting.set(i, !busy && waiting.size === 0);
      busy = true;
    } else if (event.isTurnEnd(ev.kind) || (event.isToolResult(ev.kind) && isPoint(ev))) {
      for (const k of waiting.keys()) waiting.set(k, true);
      if (event.isTurnEnd(ev.kind)) busy = false;
    } else if (isAct(ev)) {
      busy = true;
      if (!isPoint(ev)) return;
      for (const [k, passed] of waiting) {
        if (!passed) continue;
        readAt.set(k, i);
        waiting.delete(k);
      }
    }
  });
  return new Set(waiting.keys());
}

// エージェントに送った発言か(送り手は問わない)。
function isSent(ev: event.Event): boolean {
  return event.isMessage(ev.kind) && event.isUser(ev.role) && !isNotice(ev);
}
