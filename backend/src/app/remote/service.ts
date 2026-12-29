// 別の PC の tsumugi とつなぐ。接続コード、相手の一覧、オンとオフを持つ。
// 鍵も相手もメモリにだけ持つ。ログに、鍵、合言葉、コードを出さない。
//
// 待つのは listen と dial と相手の返事だけで、状態は同期の区間で変える。
// 待ちから戻ったら世代を見て、止められていれば、開いたものを閉じて投げる。
import { ConflictError, ValidationError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { Publisher } from "../events";
import { Serial } from "../internal/serial";
import type { RemoteSwitch } from "../settings/remoteswitch";
import { Link, type Side } from "./link";
import type { Conn, Identity, Transport } from "./transport";

// dial を始めてから、TLS がつながるまでの上限。
const dialMs = 10_000;

const off = () => new ConflictError("リモート接続がオフです");
const unreachable = () =>
  new ConflictError("相手の PC に届きません。アドレスと、相手の PC の接続コードがまだ有効かを確かめてください");
const mismatched = () => new ConflictError("接続コードを作成した PC と違います。アドレスを確かめてください");

export type Deps = {
  readonly transport: Transport;
  readonly publisher: Publisher;
  readonly now: () => Date;
  readonly random: (bytes: number) => Uint8Array;
  readonly name: string; // この PC の名前
  readonly after: (ms: number, fn: () => void) => () => void; // 戻り値で取り消す
};

export type Status = {
  readonly code: string | undefined;
  readonly addresses: readonly { readonly name: string; readonly address: string }[]; // コードが無ければ 0 件
  readonly peers: readonly { readonly fingerprint: remote.Fingerprint; readonly name: string }[]; // つながった順
};

// 出しているコードと、その待ち受け。
type Offering = {
  readonly offer: remote.Offer;
  readonly listener: { close(): void };
  readonly cancelExpiry: () => void;
};

type Peer = { readonly name: string; readonly link: Link };

export class Service implements RemoteSwitch {
  private readonly d: Deps;
  private on = false;
  // stop のたびに進める
  private generation = 0;
  private identity: Identity | undefined;
  private offering: Offering | undefined;
  // 照合の前のものも含む、生きている接続
  private readonly links = new Set<Link>();
  private readonly peers = new Map<remote.Fingerprint, Peer>();
  // 待っている dial を取り消す関数
  private readonly dials = new Set<() => void>();
  private readonly issuing = new Serial();

  constructor(d: Deps) {
    this.d = d;
  }

  // オンにする。待ち受けも鍵の用意もしない。
  start(): void {
    this.on = true;
  }

  isOn(): boolean {
    return this.on;
  }

  // 待ち受け、接続、タイマー、コード、鍵を全部捨てる。
  stop(): void {
    this.on = false;
    this.generation++;
    this.identity = undefined;
    this.dropOffer();
    for (const cancel of this.dials) cancel();
    for (const link of this.links) link.close(off());
  }

  status(): Status {
    // スリープなどで期限のタイマーが遅れるので、時刻でも見る
    const offer = this.offering?.offer;
    const code = offer === undefined || offer.expired(this.d.now()) ? undefined : remote.formatCode(offer.code);
    return {
      code,
      addresses: code === undefined ? [] : this.d.transport.addresses(),
      peers: Array.from(this.peers, ([fingerprint, p]) => ({ fingerprint, name: p.name })),
    };
  }

  // 前のコードを捨てて、新しいコードで待ち受ける。
  async issueCode(): Promise<void> {
    const generation = this.generationIfOn();
    await this.issuing.run(async () => {
      this.check(generation);
      const identity = this.ensureIdentity();
      // ポートは 1 つなので、前の待ち受けを閉じてから開く
      this.dropOffer();
      const listener = await this.d.transport
        .listen(identity, (conn) => this.accept(generation, conn))
        .catch((e: unknown) => {
          this.check(generation);
          throw e;
        });
      if (generation !== this.generation) {
        listener.close();
        throw off();
      }
      const code = remote.newCode(this.d.transport.fingerprint(identity), this.d.random(16));
      const expiresAt = new Date(this.d.now().getTime() + remote.codeLifetimeMs);
      this.offering = {
        offer: new remote.Offer({ code, expiresAt }),
        listener,
        cancelExpiry: this.d.after(remote.codeLifetimeMs, () => this.dropOffer()),
      };
      this.changed();
    });
  }

  // 相手の hello を受けるまで待つ。
  async connect(to: remote.Address, code: remote.Code): Promise<void> {
    const generation = this.generationIfOn();
    const identity = this.ensureIdentity();
    if (code.fingerprint === this.d.transport.fingerprint(identity)) {
      throw new ValidationError("この PC で作成した接続コードです。相手の PC で入力してください");
    }
    const conn = await this.dial(generation, identity, to);
    // dial が返ってからここまでに止められると、この接続は stop が閉じられないので、open と同じ同期の区間で確かめる
    if (generation !== this.generation) {
      conn.close();
      throw off();
    }
    if (conn.peer !== code.fingerprint) {
      conn.close();
      throw mismatched();
    }
    await new Promise<void>((resolve, reject) => {
      this.open(conn, code.fingerprint, { kind: "joiner", secret: code.secret }, resolve, reject);
    });
    this.check(generation);
  }

  private async dial(generation: number, identity: Identity, to: remote.Address): Promise<Conn> {
    const abort = new AbortController();
    const cancelTimeout = this.d.after(dialMs, () => abort.abort(unreachable()));
    const cancel = () => {
      cancelTimeout();
      abort.abort(off());
    };
    this.dials.add(cancel);
    try {
      const conn = await this.d.transport.dial(identity, to, abort.signal);
      // 取り消しと入れ違いに返った接続は残さない
      if (abort.signal.aborted) {
        conn.close();
        throw abort.signal.reason;
      }
      return conn;
    } catch (e) {
      this.check(generation);
      throw e;
    } finally {
      cancelTimeout();
      this.dials.delete(cancel);
    }
  }

  // 出した側が受けた接続。
  private accept(generation: number, conn: Conn): void {
    const fingerprint = conn.peer;
    if (generation !== this.generation || fingerprint === undefined) {
      conn.close();
      return;
    }
    if (this.offering?.offer.expired(this.d.now())) {
      this.dropOffer();
      conn.close();
      return;
    }
    const side: Side = {
      kind: "host",
      matches: (secret) => this.offering?.offer.accepts(secret, this.d.now()) ?? false,
      consume: () => this.dropOffer(),
    };
    this.open(conn, fingerprint, side);
  }

  private open(
    conn: Conn,
    fingerprint: remote.Fingerprint,
    side: Side,
    onOpen?: () => void,
    onFail?: (reason: ConflictError) => void,
  ): void {
    const link: Link = new Link(conn, side, {
      name: this.d.name,
      after: this.d.after,
      onHello: (name) => {
        // 同じ相手がつなぎ直したら、新しい接続に置き換える
        const old = this.peers.get(fingerprint);
        // Map の順がつながった順になるように、入れ直す
        this.peers.delete(fingerprint);
        this.peers.set(fingerprint, { name, link });
        old?.link.close();
        this.changed();
        onOpen?.();
      },
      onEnd: (reason) => {
        this.links.delete(link);
        if (this.peers.get(fingerprint)?.link === link) {
          this.peers.delete(fingerprint);
          this.changed();
        }
        // hello を受けたあとなら、待っている側はもう終わっているので何も起きない
        onFail?.(reason);
      },
    });
    this.links.add(link);
    link.start();
  }

  private dropOffer(): void {
    const offering = this.offering;
    if (offering === undefined) return;
    this.offering = undefined;
    offering.cancelExpiry();
    offering.listener.close();
    this.changed();
  }

  // いまの世代。オフなら投げる。
  private generationIfOn(): number {
    if (!this.on) throw off();
    return this.generation;
  }

  private check(generation: number): void {
    if (generation !== this.generation) throw off();
  }

  private ensureIdentity(): Identity {
    this.identity ??= this.d.transport.createIdentity();
    return this.identity;
  }

  private changed(): void {
    this.d.publisher.publish({ type: "RemoteChanged" });
  }
}
