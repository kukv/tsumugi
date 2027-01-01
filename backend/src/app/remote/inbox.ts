// 相手からの送信の受け付け。相手ごとに、終わった送信の ID を覚え、1 件ずつ、1 分の数を限る。
// 会話の記録とエージェントは知らない。
import type * as remote from "../../domain/remote/remote";
import type { Received } from "../session/session";

// 相手ごとに覚える ID の数。
const maxRemembered = 32;
// windowMs の間に、処理を始める数の上限。
const maxStarts = 10;
const windowMs = 60_000;

// Refused は、相手に reason で断ることを表す。
export class Refused extends Error {
  readonly reason: remote.RefusedReason;

  constructor(reason: remote.RefusedReason) {
    super("相手の PC からの頼みを断ります");
    this.name = "Refused";
    this.reason = reason;
  }
}

// unconfirmed は、記録に残ったか分からないままの ID
type Remembered =
  | { readonly kind: "accepted" | "uncertain" }
  | { readonly kind: "unconfirmed"; readonly messageID: string };

type Peer = {
  readonly ids: Map<string, Remembered>; // 覚えた順
  // 処理中の送信。admitted は、記録に進んだか
  processing: { readonly sendId: string; readonly admitted: () => boolean } | undefined;
  starts: number[]; // 処理を始めた時刻
};

export class Inbox {
  private readonly now: () => Date;
  // 相手に送信を許していなければ投げる
  private readonly allow: (fingerprint: remote.Fingerprint) => void;
  private readonly peers = new Map<remote.Fingerprint, Peer>();

  constructor(now: () => Date, allow: (fingerprint: remote.Fingerprint) => void) {
    this.now = now;
    this.allow = allow;
  }

  // 終わった ID には、許可を見ずに同じ結果を返す(前に届いた文に「許可が無い」と答えると、届いていないことになる)。
  // run が投げた ID は覚えないので、送り直せる。
  // busy は、その ID の文が届いていないと言い切れるときだけ返す。admitted は、この送信が記録に進んだかを返す。
  async accept(
    fingerprint: remote.Fingerprint,
    sendId: string,
    run: () => Promise<Received>,
    hasMessage: (messageID: string) => Promise<boolean>,
    admitted: () => boolean,
  ): Promise<"accepted" | "busy" | "uncertain"> {
    const known = this.peers.get(fingerprint)?.ids.get(sendId);
    if (known !== undefined && known.kind !== "unconfirmed") return known.kind;
    // 処理中の ID は届くかもしれないので、許可を見る前に返す(denied は届いていないという意味になる)。
    // 記録に進んだものと、読み直し中の未確認のものは、記録に残っているかもしれない
    const processing = this.peers.get(fingerprint)?.processing;
    if (processing?.sendId === sendId) return known !== undefined || processing.admitted() ? "uncertain" : "busy";
    if (known === undefined) this.allow(fingerprint);
    const peer = this.peerOf(fingerprint);
    // 未確認の ID は、ほかの送信が終わるまで読み直さない
    if (peer.processing !== undefined) return known === undefined ? "busy" : "uncertain";
    peer.processing = { sendId, admitted };
    try {
      if (known !== undefined) {
        const found = await hasMessage(known.messageID).catch(() => undefined);
        if (found === undefined) return "uncertain";
        if (found) {
          remember(peer, sendId, { kind: "uncertain" });
          return "uncertain";
        }
        // 記録に無かったので、初めての送信と同じに扱う
        peer.ids.delete(sendId);
        this.allow(fingerprint);
      }
      const now = this.now().getTime();
      peer.starts = peer.starts.filter((at) => now - at < windowMs);
      if (peer.starts.length >= maxStarts) return "busy";
      peer.starts.push(now);
      const got = await run();
      if (got.kind === "unconfirmed") {
        remember(peer, sendId, got);
        return "uncertain";
      }
      const kind = got.kind === "accepted" ? "accepted" : "uncertain";
      remember(peer, sendId, { kind });
      return kind;
    } finally {
      peer.processing = undefined;
    }
  }

  private peerOf(fingerprint: remote.Fingerprint): Peer {
    let peer = this.peers.get(fingerprint);
    if (peer === undefined) {
      peer = { ids: new Map(), processing: undefined, starts: [] };
      this.peers.set(fingerprint, peer);
    }
    return peer;
  }
}

function remember(peer: Peer, sendId: string, value: Remembered): void {
  peer.ids.delete(sendId);
  peer.ids.set(sendId, value);
  const oldest = peer.ids.keys().next().value;
  if (peer.ids.size > maxRemembered && oldest !== undefined) peer.ids.delete(oldest);
}
