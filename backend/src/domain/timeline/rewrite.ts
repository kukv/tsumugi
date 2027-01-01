// 発言の書き直しの規則。何が残り、どこから再開し、何を送り直すかを、記録の並びだけから決める。
import * as event from "./event";
import { toolWsSpec } from "./item";

// 書き直しのあと、まだ済んでいない再開。
export type Resumption = {
  // 戻り先から始め直すか。偽なら、戻り先からの続きは claude の側に残っているので、ふつうに再開して resend だけを送る。
  readonly rewound: boolean;
  // 再開する戻り先。無ければ新しいセッションで始める(rewound が偽なら使わない)。
  readonly resumeAt?: string;
  // 戻り先より後にあって、もう残っていない記録(前の書き直しで消えた分も入る)。エージェントは覚えていない。
  readonly dropped: readonly event.Event[];
  // 残っている発言のうち、戻り先までに読まれたと言い切れないもの。古い順。
  readonly resend: readonly event.MessageEvent[];
};

// current は記録の順に、書き直した発言から書き直しの記録までを除く。
export function current(events: readonly event.Event[]): readonly event.Event[] {
  if (!events.some((ev) => ev.kind === "rewrite")) return events;
  return keptIndexes(events).flatMap((i) => events[i] ?? []);
}

// rewritable は書き直せる発言の ID → 戻り先("" は新しいセッション)を返す。
// events は保存したままの並び、session は今のセッション ID(無ければ "")。
// 戻り先は、発言より前にある今のセッションの最後の記録。無ければ、エージェントがまだ何もしていないときだけ新しいセッションで始める。
// 圧縮より前の記録には戻れないので、最後の圧縮のあとの最初の応答より前の発言は、書き直せない(beforeCompaction)。
export function rewritable(events: readonly event.Event[], session: string): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  let running = "";
  let point = "";
  let acted = false;
  const kept = current(events);
  const from = barrier(kept);
  for (const [i, ev] of kept.entries()) {
    if (ev.kind === "session") running = ev.sessionID;
    if (isAct(ev)) acted = true;
    if (session !== "" && running === session) point = pointOf(ev) ?? point;
    if (i < from || ev.kind !== "message" || !isOwn(ev) || ev.messageID === undefined) continue;
    if (point !== "" || !acted) out.set(ev.messageID, point);
  }
  return out;
}

// beforeCompaction は、発言 messageID が、会話の圧縮のせいで書き直せないかを返す。
export function beforeCompaction(events: readonly event.Event[], messageID: string): boolean {
  const kept = current(events);
  return kept.slice(0, barrier(kept)).some((ev) => ev.kind === "message" && isOwn(ev) && ev.messageID === messageID);
}

// barrier は、kept の最後の圧縮のあとで、最初に戻り先にできる記録の位置。まだ無ければ末尾、圧縮が無ければ 0。
function barrier(kept: readonly event.Event[]): number {
  const at = kept.findLastIndex((ev) => ev.kind === "compacted");
  if (at < 0) return 0;
  const next = kept.findIndex((ev, i) => i > at && isPoint(ev));
  return next < 0 ? kept.length : next;
}

// resumption は、最後の書き直しがまだ済んでいないときだけ ok。
// そのあとに、エージェントの応答か道具の記録の ID が残るまでは、戻り先から始め直す。
// セッションの始まりとエラーでは足りない(claude の側に、切った先が書かれたとは限らない)。
// 圧縮の記録があれば、切った先が書かれていて、戻り先には戻れないので、続きから送る。
// ID が残っても、それが取り消しの知らせなど先に送った文への返事だけなら、書き直した発言まではまだ読まれていないので、送り直す。
// 始め直しの知らせがあれば済んでいる(要約と一緒に届け直してある)。
export function resumption(events: readonly event.Event[]): Resumption | undefined {
  const at = events.findLastIndex((ev) => ev.kind === "rewrite");
  const last = events[at];
  if (last?.kind !== "rewrite" || events.slice(at + 1).some(isRestart)) return undefined;
  const unread = unreadIndexes(events);
  if (events.slice(at + 1).some((ev) => isPoint(ev) || ev.kind === "compacted")) {
    // そのあとにふつうに送った発言は入れない
    const fresh = events.findIndex((ev, i) => i > at && isOwn(ev));
    const resend = messagesAt(events, (i) => i <= fresh && unread.has(i));
    if (resend.length === 0) return undefined;
    return { rewound: false, dropped: [], resend };
  }
  return {
    rewound: true,
    resumeAt: last.resumeAt,
    dropped: droppedAt(events, at),
    resend: messagesAt(events, (i) => unread.has(i)),
  };
}

function messagesAt(events: readonly event.Event[], at: (i: number) => boolean): readonly event.MessageEvent[] {
  return events.filter((ev, i): ev is event.MessageEvent => ev.kind === "message" && at(i));
}

// needsNotice は、取り消したことをエージェントに知らせるべきかを返す。消えた分に、道具の呼び出しか、ほかの相手から届いた文があるとき。
export function needsNotice(dropped: readonly event.Event[]): boolean {
  return dropped.some((ev) => ev.kind === "tool_use" || isReceived(ev));
}

// isUnseenNotice は、エージェントに送る文が、会話に出ない知らせ(書き直しの知らせと、始め直しの要約)かを返す。
// アプリからの文のうち、ID があるのはこの 2 つだけ。
export function isUnseenNotice(ev: event.Event): ev is event.MessageEvent & { readonly messageID: string } {
  return ev.kind === "message" && ev.from === event.fromApp && ev.messageID !== undefined;
}

// submitsSpec は、記録の中でエージェントが spec の承認を求めたかを返す。
export function submitsSpec(events: readonly event.Event[]): boolean {
  return events.some((ev) => ev.kind === "tool_use" && ev.toolName === toolWsSpec);
}

// vanishing は、発言 messageID を書き直すと残っている記録から消えるものを返す。
export function vanishing(events: readonly event.Event[], messageID: string): readonly event.Event[] {
  const kept = current(events);
  const from = kept.findIndex((ev) => ev.kind === "message" && isOwn(ev) && ev.messageID === messageID);
  return from < 0 ? [] : kept.slice(from);
}

// 溜め置きの整理の結果。
export type Settled = {
  // 溜め置きに残すもの。並びは変えない。
  readonly keep: readonly event.MessageEvent[];
  // 残すもののうち、書き直しで記録から消えたもの。書き直しのあとに記録し直す。
  readonly restore: readonly event.MessageEvent[];
};

// settle は、書き直しを記録した events に合わせて溜め置き queued を整理する。
// ほかの相手から届いてまだ読まれていない文は、消えた範囲にあっても残す。
// 外すのは、消えた利用者自身の発言と、書き直しより前に作った、記録に無いもの(始め直しの要約。消えた発言が入っていることがある)。
// 書き直しよりあとに作った要約は残す(始め直したことを記録できなかったときに外すと、残っているやり取りを忘れる)。
export function settle(events: readonly event.Event[], queued: readonly event.MessageEvent[]): Settled {
  const kept = current(events);
  const shown = (q: event.MessageEvent) => kept.some((ev) => event.sameMessage(ev, q));
  const recorded = (q: event.MessageEvent) => events.some((ev) => event.sameMessage(ev, q));
  const at = events.findLast((ev) => ev.kind === "rewrite")?.at.getTime() ?? -Infinity;
  const isNew = (q: event.MessageEvent) => q.from === event.fromApp && !recorded(q) && q.at.getTime() > at;
  const keep = queued.filter((q) => shown(q) || isNew(q) || (!isOwn(q) && recorded(q)));
  return { keep, restore: keep.filter((q) => !shown(q) && recorded(q)) };
}

// isOwn は、利用者がその会話の相手に書いた発言かを返す。
export function isOwn(ev: event.Event): boolean {
  return ev.kind === "message" && ev.role === "user" && ev.from === undefined && ev.to === undefined;
}

// isReceived は、ほかの相手(リードやエージェント)から届いた文か、利用者がほかの相手に書いた発言の写しかを返す。
export function isReceived(ev: event.Event): boolean {
  return (
    ev.kind === "message" &&
    ev.role === "user" &&
    ev.from !== event.fromApp &&
    ev.from !== event.fromAppToUser &&
    !isOwn(ev)
  );
}

// エージェントがしたこと(応答か道具の呼び出し)か。
function isAct(ev: event.Event): boolean {
  return ev.kind === "tool_use" || (ev.kind === "message" && ev.role === "assistant");
}

// 戻り先にできる記録か。サブエージェントのものと古い記録は ID が無い。
function isPoint(ev: event.Event): boolean {
  return pointOf(ev) !== undefined;
}

// 戻り先にできる記録の ID。戻り先にできなければ undefined。
function pointOf(ev: event.Event): string | undefined {
  if (ev.kind === "tool_use" || ev.kind === "tool_result") return ev.messageID;
  return ev.kind === "message" && ev.role === "assistant" ? ev.messageID : undefined;
}

// 始め直しの知らせか。利用者に向けたほかの知らせ(event.autoNotice)は ID を持つ。
function isRestart(ev: event.Event): boolean {
  return ev.kind === "message" && ev.from === event.fromAppToUser && ev.messageID === undefined;
}

// kept(残っている記録の位置)から、書き直した発言より後を外す。
function cut(events: readonly event.Event[], kept: number[], rewrite: event.RewriteEvent): void {
  const from = kept.findLastIndex((i) => {
    const ev = events[i];
    return ev?.kind === "message" && isOwn(ev) && (ev.messageID ?? "") === rewrite.messageID;
  });
  if (from >= 0) kept.length = from;
}

function keptIndexes(events: readonly event.Event[]): readonly number[] {
  const kept: number[] = [];
  events.forEach((ev, i) => {
    if (ev.kind === "rewrite") cut(events, kept, ev);
    else kept.push(i);
  });
  return kept;
}

// 位置 at の書き直しの戻り先の位置。新しいセッションなら -1。
function pointIndex(events: readonly event.Event[], at: number): number {
  const ev = events[at];
  if (ev?.kind !== "rewrite" || ev.resumeAt === undefined) return -1;
  return events.slice(0, at).findLastIndex((x) => pointOf(x) === ev.resumeAt);
}

// 位置 at の書き直しで、戻り先より後にあって残っていない記録。
function droppedAt(events: readonly event.Event[], at: number): readonly event.Event[] {
  const kept = new Set(keptIndexes(events.slice(0, at + 1)));
  const point = pointIndex(events, at);
  return events.filter((ev, i) => i > point && i < at && !kept.has(i) && ev.kind !== "rewrite");
}

// unreadIndexes は、残っている発言のうち、読まれたと言い切れないものの位置を返す。迷ったら読まれていないとする。
//
// 作業中に送った発言は道具の区切りで読まれるので、発言 → 区切り(道具の結果かターンの終わり)→ エージェントがしたこと、の順に並んだら読まれている。
// ただし、道具を並列に呼ぶと、発言より前に始まった応答の続きが、先に終わった道具の結果のあとに来る。続きは発言を読んでいないので、
// 道具の結果のあとは、そこで初めて現れた応答だけを数える。どの応答か分からない記録(ID が無い)は数えず、ターンの終わりを待つ。
// 前の発言が全部読まれていて、ターンも動いていないときに送った発言は、区切りが無くても次にエージェントがしたことで読まれている。
// 書き直しのあとは戻り先までの記憶に戻るので、戻り先より後で読まれた発言は、読まれていないに戻す。
// ターンは溜まっている発言の先頭から始まるので、始まり(セッションの始まり)のときに待っている発言が 1 つだけなら、それを読んでいる。
// 自分のターンが応答なしで終わった発言(/compact や、応答の前の中断)は、読まれたとはみなさないが、次の発言の判定は妨げない。
// 書き直しと始め直しのあとは、記録に残らない知らせや要約を先に読むことがあるので、そのターンが終わるまでは、発言のターンとみなさない。
//
// 並びだけでは言い切れなくても、応答か道具の呼び出しの replyTo に ID があれば読まれている(claude が、読んだと示した)。
// 途中で読み足した発言の ID は付かないので、ID が無いことは、読まれていない証拠にしない。
// 並びの判定はそのまま続け、名指しされた発言だけを最後に除く。ほかの発言の判定は変えない。
function unreadIndexes(events: readonly event.Event[]): ReadonlySet<number> {
  const kept: number[] = [];
  const readAt = new Map<number, number>(); // 読まれた発言の位置 → 読まれたと分かった記録の位置
  const namedAt = new Map<number, number>(); // 発言の位置 → それを読んだと示した、最初の記録の位置
  // まだ読まれていない発言の位置 → この位置より後に始まった応答なら読んでいる。区切りを過ぎていなければ Infinity、次の応答が必ず読むなら -1
  let waiting = new Map<number, number>();
  const begunAt = new Map<string, number>(); // 応答の ID → 最初の記録の位置
  let busy = false;
  let hidden = false; // 記録に残らない知らせや要約を、先に読んでいるかもしれないか
  let own = -1; // 動いているターンが、その発言から始まったと言い切れる発言の位置。無ければ -1
  const ended = new Set<number>(); // 自分のターンが終わった発言の位置
  const queue = () => [...waiting.keys()].filter((k) => !ended.has(k));
  const begin = (k: number) => {
    waiting.set(k, -1);
    own = k;
  };

  events.forEach((ev, i) => {
    if (ev.kind === "rewrite") {
      cut(events, kept, ev);
      const point = pointIndex(events, i);
      const unread = kept.filter((k) => {
        const m = events[k];
        return m !== undefined && isSent(m) && (readAt.get(k) ?? Infinity) > point;
      });
      for (const k of unread) readAt.delete(k);
      for (const [k, at] of namedAt) if (at > point) namedAt.delete(k);
      waiting = new Map(unread.map((k) => [k, Infinity]));
      hidden = needsNotice(droppedAt(events, i));
      busy = hidden;
      own = -1;
      ended.clear();
      return;
    }
    kept.push(i);
    if (isRestart(ev)) {
      waiting = new Map([...waiting.keys()].map((k) => [k, Infinity]));
      hidden = true;
      busy = true;
      own = -1;
      ended.clear();
    } else if (isSent(ev)) {
      if (!busy && queue().length === 0) begin(i);
      else waiting.set(i, Infinity);
      busy = true;
    } else if (ev.kind === "session") {
      const [head, ...rest] = queue();
      if (!hidden && head !== undefined && rest.length === 0) begin(head);
    } else if (ev.kind === "turn_end" || (ev.kind === "tool_result" && isPoint(ev))) {
      const since = ev.kind === "turn_end" ? -1 : i;
      for (const [k, v] of waiting) waiting.set(k, Math.min(v, since));
      if (ev.kind !== "turn_end") return;
      if (own >= 0) ended.add(own);
      own = -1;
      busy = false;
      hidden = false;
    } else if (ev.kind === "tool_use" || (ev.kind === "message" && ev.role === "assistant")) {
      busy = true;
      if (!isPoint(ev)) return;
      for (const k of waiting.keys()) {
        const m = events[k];
        const id = m?.kind === "message" ? m.messageID : undefined;
        if (id !== undefined && ev.replyTo?.includes(id) && !namedAt.has(k)) namedAt.set(k, i);
      }
      if (ev.responseID !== undefined && !begunAt.has(ev.responseID)) begunAt.set(ev.responseID, i);
      // ID が無ければいつ始まったか分からないので、いちばん前とみなす
      const begun = ev.responseID === undefined ? 0 : (begunAt.get(ev.responseID) ?? 0);
      for (const [k, since] of waiting) {
        if (begun <= since) continue;
        readAt.set(k, i);
        waiting.delete(k);
      }
    }
  });
  return new Set([...waiting.keys()].filter((k) => !namedAt.has(k)));
}

// エージェントに送った発言か(送り手は問わない)。
function isSent(ev: event.Event): boolean {
  return ev.kind === "message" && ev.role === "user" && ev.from !== event.fromAppToUser;
}
