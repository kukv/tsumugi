import { ConflictError, errorText } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { Serial } from "../internal/serial";
import type { Channel, Endpoint } from "./channel";
import type { Clock, Greeting, PeerRepository } from "./deps";
import * as handshake from "./handshake";
import { Mailbox } from "./mailbox";
import { Receipts } from "./receipts";
import { serve } from "./serve";
import { Wire } from "./wire";

const connectLimitMs = 10_000;
const pairLimitMs = 30_000;
const maxHandshakes = 16;

export type HostDeps = {
  readonly self: handshake.Self;
  readonly name: remote.DeviceName;
  readonly greeting: Greeting;
  readonly peers: PeerRepository;
  readonly endpoint: Endpoint;
  readonly clock: Clock;
};

// Visit は受けた接続 1 つ。id は名乗った鍵の ID で、online になるまでは確かめていない。
type Visit = { readonly box: Mailbox; id: remote.PeerID | undefined; online: boolean };

// Host は、ほかの PC からの接続を受ける。受け付けは初めはオフ。
// 二重に実行しないための記録を持つので、アプリが動いているあいだ 1 つだけ作る(greeting.boot と同じ長さ)。
export class Host {
  private accepting = false;
  private pairing: remote.Pairing | undefined;
  private readonly visits = new Set<Visit>();
  private handshakes = 0;
  // scrypt は 1 回 128 MB 使うので、並べて流さない
  private readonly stretching = new Serial();
  private readonly receipts: Receipts;

  constructor(private readonly d: HostDeps) {
    this.receipts = new Receipts(d.clock);
  }

  // 受け付けを切り替える。オフにしたら、つながっている接続をその場で切り、コードも無効にする。
  setAccepting(on: boolean): void {
    this.accepting = on;
    if (on) return;
    this.pairing?.cancel();
    this.pairing = undefined;
    this.cut(() => true);
  }

  // 新しいコードを出す。前のコードは無効になる。
  startPairing(): { readonly code: remote.Code; readonly expiresAt: Date } {
    if (!this.accepting) throw new ConflictError("リモート接続がオフです");
    this.pairing?.cancel();
    this.pairing = new remote.Pairing(
      remote.Code.generate(),
      new Date(this.d.clock.now().getTime() + remote.codeLifetimeMs),
    );
    return this.pairing;
  }

  // 許可を取り消し、つながっている接続と握手の途中の接続を切る。始まった操作は止めない。
  async revoke(id: remote.PeerID): Promise<void> {
    const same = (v: Visit): boolean => v.id === id;
    // 消すのを待つあいだに、進んでいた握手が通ったり、新しくつながったりするので、前とあとの両方で切る
    this.cut(same);
    try {
      await this.d.peers.delete(id);
    } finally {
      this.cut(same);
    }
    console.info("ほかの PC の許可を取り消しました", { peer: id });
  }

  // 新しい接続を受ける。login は tailscale serve が付けた利用者名。投げない。
  accept(channel: Channel, login: string | undefined): void {
    const box = new Mailbox(channel);
    if (!this.accepting || this.handshakes >= maxHandshakes) {
      box.close();
      return;
    }
    const visit: Visit = { box, id: undefined, online: false };
    this.visits.add(visit);
    box.onClose(() => this.visits.delete(visit));
    this.handshakes++;
    void this.welcome(visit, login)
      .catch((e) => {
        console.error("ほかの PC からの接続を受けられません", { err: errorText(e) });
        box.close();
      })
      .finally(() => {
        this.handshakes--;
      });
  }

  private cut(which: (v: Visit) => boolean): void {
    for (const v of this.visits) if (which(v)) v.box.close();
  }

  private async welcome(visit: Visit, login: string | undefined): Promise<void> {
    const { box } = visit;
    let stopLimit = this.d.clock.after(connectLimitMs, () => box.close());
    box.onClose(() => stopLimit());
    const v = await handshake.greetClient(box, this.d.self);
    if (!v.ok) {
      this.refuse(visit, v.reason);
      return;
    }
    visit.id = this.d.self.crypto.peerID(v.key);
    if (v.purpose === "connect") {
      if (await this.connect(visit, v, login)) stopLimit();
      return;
    }
    if (box.closed) return;
    stopLimit();
    stopLimit = this.d.clock.after(pairLimitMs, () => box.close());
    await this.pair(visit, v, login);
  }

  // refuse は、断った理由をログにだけ残して切る。
  private refuse(visit: Visit, reason: string): void {
    // closed は、つながっているかを見るだけの接続や時間切れでも起きる
    if (reason !== "closed") console.warn("ほかの PC からの接続を断りました", { peer: visit.id, reason });
    visit.box.close();
  }

  // 認証を済ませ、要求を受け始めたら true。
  private async connect(visit: Visit, v: handshake.Visitor, login: string | undefined): Promise<boolean> {
    const { box } = visit;
    const { self, greeting, clock, peers, endpoint } = this.d;
    const signed = await handshake.verifyClient(box, self, v);
    if (!signed.ok) {
      this.refuse(visit, signed.reason);
      return false;
    }
    const peer = (await peers.list()).find((p) => p.key === v.key);
    // 待つあいだに取り消されていれば、もう切れている
    if (box.closed) return false;
    if (peer === undefined || login === undefined || peer.login !== login) {
      handshake.reject(box, self, v);
      this.refuse(visit, peer === undefined ? "not_allowed" : "login");
      return false;
    }
    const codec = handshake.accept(box, self, v);
    if (codec === undefined) {
      this.refuse(visit, "malformed");
      return false;
    }
    const wire = new Wire(box, codec, clock);
    const theirs = await wire.greet(greeting);
    if (theirs === undefined || wire.closed) return false;
    if (theirs.version !== greeting.version) {
      this.refuse(visit, "version");
      return false;
    }
    // 相手が切れたことに先に気づいてつなぎ直してきたとき、こちらに残っている古い接続を切る
    this.cut((o) => o.online && o.id === visit.id);
    visit.online = true;
    console.info("ほかの PC がつながりました", { peer: peer.id, name: peer.name });
    wire.onClose(() => console.info("ほかの PC との接続が切れました", { peer: peer.id, name: peer.name }));
    serve(wire, { endpoint, receipts: this.receipts, owner: peer.id, restricted: true });
    return true;
  }

  private async pair(visit: Visit, v: handshake.Visitor, login: string | undefined): Promise<void> {
    const { box } = visit;
    const { self, clock, peers, name } = this.d;
    const got = await handshake.receiveProof(box, self, v);
    if (!got.ok) {
      this.refuse(visit, got.reason);
      return;
    }
    const refuse = (reason: string): void => {
      handshake.rejectPairing(box);
      this.refuse(visit, reason);
    };
    const { pairing } = this;
    if (login === undefined) return refuse("login");
    // 計算の前に 1 回と数える。並べてつながれても、試せる回数は増えない
    if (pairing === undefined || !pairing.tryOnce(clock.now())) return refuse("no_code");
    const confirm = await this.stretching.run(async () =>
      box.closed ? undefined : handshake.checkCode(self, v, got.proof, pairing.code),
    );
    if (box.closed) return;
    if (confirm === undefined) return refuse("wrong_code");
    if (!pairing.consume()) return refuse("no_code");
    const peer = remote.newPeer({ id: self.crypto.peerID(v.key), name: got.proof.name, key: v.key, login });
    await peers.save(peer);
    // 保存を待つあいだに、受け付けをやめたか、許可を取り消したか、相手が切れた。許可を残さない
    if (box.closed) {
      await peers.delete(peer.id);
      return this.refuse(visit, "closed");
    }
    console.info("ほかの PC を許可しました", { peer: peer.id, name: peer.name });
    confirm(box, name);
    box.close();
  }
}
