// 会話の要約。長さはコードポイントで数える。
import * as event from "./event";
import { relayInput } from "./item";
import { current, isReceived } from "./rewrite";

// 要約に入れる 1 件の長さの上限。
const digestItemLimit = 2000;
// 要約全体の長さの上限。
const digestLimit = 16000;

const digestCut = "…（以下略）";
const digestEmpty = "（まだ会話はありません）";
const digestSep = "\n\n";

// 昇格の引き継ぎに使う、ソロのエージェントとの会話の要約。
// 利用者の発言(from も to も空の user の message)とエージェントの発言(assistant の message)の本文だけを古い順に並べる。
// 作業、許可確認、エラーなどと、書き直しで消えたやり取りは入れない。
// 1 件は digestItemLimit までにし、超えた分は「…（以下略）」にする。
// 全体は digestLimit までにし、新しい発言から残して、省いた件数を先頭に書く。
export function digest(events: readonly event.Event[], agentName: string): string {
  const blocks: string[] = [];
  for (const ev of current(events)) {
    if (ev.kind !== "message") continue;
    if (ev.role === "user" && ev.from === undefined && ev.to === undefined) {
      blocks.push(digestBlock("利用者", ev.text));
    } else if (ev.role === "assistant") {
      blocks.push(digestBlock(agentName, ev.text));
    }
  }
  return joinDigest(blocks);
}

// セッションの記録が消えた name に渡す、それまでの自分のやり取りの要約。長さの上限は digest と同じ。
// 書き直しで消えたやり取りは入れない。digest と違い、リードやエージェント、アプリから届いた文と、ws_msg や ws_spawn で送った文も入れる
// (利用者と直接話すのはタスクの一部だけなので、無いと何を頼まれ、何を頼んだかが分からなくなる)。
export function recap(events: readonly event.Event[], name: string): string {
  const blocks: string[] = [];
  for (const ev of current(events)) {
    if (ev.kind === "tool_use") {
      const { peer, text } = relayInput(ev);
      if (text !== "") blocks.push(digestBlock(name + " → " + peer, text));
    } else if (ev.kind !== "message" || ev.from === event.fromAppToUser) {
      continue;
    } else if (ev.role === "assistant") {
      blocks.push(digestBlock(name, ev.text));
    } else if (ev.from === event.fromApp) {
      blocks.push(digestBlock("tsumugi アプリ", ev.text));
    } else if (ev.from !== undefined) {
      blocks.push(digestBlock(ev.from, ev.text));
    } else if (ev.to !== undefined) {
      blocks.push(digestBlock(event.copyHead(ev), ev.text));
    } else {
      blocks.push(digestBlock("利用者", event.body(ev)));
    }
  }
  return joinDigest(blocks);
}

// 書き直しで消えた記録のうち、ほかの相手から届いた文と、利用者がほかの相手に書いた発言の写しの要約。長さの上限は digest と同じ。
// 1 件も無ければ ""。
export function received(events: readonly event.Event[]): string {
  const blocks = events.flatMap((ev) => {
    if (ev.kind !== "message" || !isReceived(ev)) return [];
    return [digestBlock(ev.from ?? event.copyHead(ev), ev.text)];
  });
  return blocks.length === 0 ? "" : joinDigest(blocks);
}

function digestBlock(head: string, text: string): string {
  return "【" + head + "】\n" + truncate(text, digestItemLimit);
}

// 古い順の blocks を、全体の上限に収まるよう新しい方から残してつなぐ。
function joinDigest(blocks: readonly string[]): string {
  if (blocks.length === 0) return digestEmpty;
  const lengths = blocks.map(runeLen);
  const sep = runeLen(digestSep);

  // 新しい方から、全体の上限に収まる分だけ残す。
  let kept = 0;
  let size = 0;
  for (const length of lengths.toReversed()) {
    const add = kept > 0 ? length + sep : length;
    if (size + add > digestLimit) break;
    size += add;
    kept++;
  }
  // 省いた件数の行も上限に含める。入らなければ、さらに古い方から減らす。
  for (let omitted = blocks.length - kept; omitted > 0 && kept > 0; omitted = blocks.length - kept) {
    if (size + runeLen(omittedLine(omitted) + digestSep) <= digestLimit) break;
    size -= (lengths[omitted] ?? 0) + sep;
    kept--;
  }

  const out = blocks.slice(blocks.length - kept).join(digestSep);
  const omitted = blocks.length - kept;
  return omitted > 0 ? omittedLine(omitted) + digestSep + out : out;
}

function omittedLine(n: number): string {
  return `（これより前の ${n} 件は省きました）`;
}

function runeLen(s: string): number {
  return [...s].length;
}

// s を limit 文字までにし、超えた分は「…（以下略）」に置き換える。
function truncate(s: string, limit: number): string {
  const r = [...s];
  if (r.length <= limit) return s;
  return r.slice(0, limit).join("") + digestCut;
}
