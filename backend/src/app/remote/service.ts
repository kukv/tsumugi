// 別の PC の tsumugi とつなぐ。接続コード、許可を待つ要求、相手の一覧、オンとオフを持つ。
// 鍵も相手もメモリにだけ持つ。ログに、鍵、合言葉、コードを出さない。
//
// 待つのは listen と dial と相手の返事だけで、状態は同期の区間で変える。
// 待ちから戻ったら世代を見て、止められていれば、開いたものを閉じて投げる。
import { ConflictError, errorText, ValidationError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { Event, Publisher } from "../events";
import { Serial } from "../internal/serial";
import type { RemoteSwitch } from "../settings/remoteswitch";
import type { Catalog } from "./catalog";
import { Exchange, notConnected } from "./exchange";
import { Link, type Side } from "./link";
import type { Conn, Identity, Transport } from "./transport";

// dial を始めてから、TLS がつながるまでの上限。
const dialMs = 10_000;

const off = () => new ConflictError("リモート接続がオフです");
const unreachable = () =>
  new ConflictError("相手の PC に届きません。アドレスと、相手の PC の接続コードがまだ有効かを確かめてください");
const mismatched = () => new ConflictError("接続コードを作成した PC と違います。アドレスを確かめてください");
const gone = () => new ConflictError("この要求はもうありません");

export type Deps = {
  readonly transport: Transport;
  readonly catalog: Catalog;
  readonly publisher: Publisher;
  readonly now: () => Date;
  readonly random: (bytes: number) => Uint8Array;
  readonly name: string; // この PC の名前
  readonly after: (ms: number, fn: () => void) => () => void; // 戻り値で取り消す
  readonly focused: () => boolean; // アプリの窓が前面か
  // 許可を待つ要求が来たことを、OS の通知で知らせる。id は要求の id
  readonly notify: (id: string) => void;
  // 鍵を置けない理由。あれば、オンでも待ち受けも接続も鍵の用意もせず、この文で断る
  readonly unavailable: string | undefined;
};

export type Status = {
  readonly code: string | undefined;
  readonly addresses: readonly { readonly name: string; readonly address: string }[]; // コードが無ければ 0 件
  readonly peers: readonly {
    readonly fingerprint: remote.Fingerprint;
    readonly name: string;
    readonly number: string; // 相手の確認番号
    readonly canListTasks: boolean; // 相手のタスクの一覧を頼めるか
  }[]; // つながった順
  // この PC の許可を待つ要求
  readonly request: { readonly id: string; readonly name: string; readonly number: string } | undefined;
  // 相手の PC の許可を待つ間の、この PC の確認番号
  readonly waitingNumber: string | undefined;
};

// 出しているコードと、その期限のタイマー。
type Offering = {
  readonly offer: remote.Offer;
  readonly cancelExpiry: () => void;
};

// host は、この接続のコードを出した側の指紋
type Peer = {
  readonly name: string;
  readonly link: Link;
  readonly host: remote.Fingerprint;
  readonly exchange: Exchange;
};

// 出した側で、合言葉が合ってからつながるまでの接続。request は、入れた側の hello を受けたあとにある。
type Pending = { readonly link: Link; readonly fingerprint: remote.Fingerprint; request?: remote.Request };

export class Service implements RemoteSwitch {
  private readonly d: Deps;
  private on = false;
  // stop のたびに進める
  private generation = 0;
  private identity: Identity | undefined;
  private offering: Offering | undefined;
  // コードより長く開くことがあるので、コードとは別に持つ
  private listener: { close(): void } | undefined;
  // 照合の前のものも含む、生きている接続
  private readonly links = new Set<Link>();
  private readonly peers = new Map<remote.Fingerprint, Peer>();
  // コードは 1 回しか使えず、作り直すと閉じるので、1 つだけ
  private pending: Pending | undefined;
  // 入れた側で、相手の PC の許可を待っている接続
  private readonly waiting = new Set<Link>();
  // 要求の id。同じ相手の古い画面から、新しい要求を許可しないように、要求ごとに変える
  private requests = 0;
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

  // stop のあとで残っている仕事(途中の listen と、開いた待ち受けを閉じること)が終わるのを待つ。reject しない。
  settled(): Promise<void> {
    return this.issuing.run(async () => {});
  }

  status(): Status {
    // 画面が理由を出せるよう、空の状態を返さずに投げる
    if (this.on) this.checkAvailable();
    // スリープなどで期限のタイマーが遅れるので、時刻でも見る
    const offer = this.offering?.offer;
    const code = offer === undefined || offer.expired(this.d.now()) ? undefined : remote.formatCode(offer.code);
    const request = this.pending?.request;
    return {
      code,
      addresses: code === undefined ? [] : this.d.transport.addresses(),
      peers: Array.from(this.peers, ([fingerprint, p]) => ({
        fingerprint,
        name: p.name,
        number: remote.confirmationNumber(fingerprint),
        canListTasks: p.exchange.canListTasks,
      })),
      request:
        request === undefined || request.expired(this.d.now())
          ? undefined
          : { id: request.id, name: request.name, number: request.number },
      waitingNumber:
        this.waiting.size === 0 || this.identity === undefined
          ? undefined
          : remote.confirmationNumber(this.d.transport.fingerprint(this.identity)),
    };
  }

  // つながっている相手のタスクの一覧を頼む。
  async tasks(fingerprint: remote.Fingerprint): Promise<remote.SharedWorkspace[]> {
    const peer = this.peers.get(fingerprint);
    if (peer === undefined) throw notConnected();
    return peer.exchange.tasks();
  }

  // この PC の出来事を受けて、一覧が変わったことを相手に知らせる。待たず、投げない。
  publish(e: Event): void {
    switch (e.type) {
      case "TaskChanged":
      case "TaskListChanged":
      case "AgentStatusChanged":
        for (const p of this.peers.values()) p.exchange.markTasks();
        return;
      case "AgentEventAppended":
      case "AgentActivitiesChanged":
      case "RemoteChanged":
      case "RemoteTasksChanged":
        return;
      default:
        e satisfies never;
    }
  }

  // 許可を待つ要求を通して、つなぐ。
  async approve(id: string): Promise<void> {
    this.requested(id).approve();
  }

  // 断る。どの理由で閉じたかは、相手に伝えない。
  reject(id: string): void {
    this.requested(id).close();
  }

  private requested(id: string): Link {
    const pending = this.pending;
    if (pending?.request?.id !== id) throw gone();
    // スリープなどで期限のタイマーが遅れるので、時刻でも見る
    if (pending.request.expired(this.d.now())) {
      pending.link.close();
      throw gone();
    }
    return pending.link;
  }

  // 前のコードを捨てて、新しいコードで待ち受ける。
  async issueCode(): Promise<void> {
    const generation = this.generationIfOn();
    await this.issuing.run(async () => {
      this.check(generation);
      const identity = this.ensureIdentity();
      // ポートは 1 つなので、前の待ち受けを閉じてから開く
      this.dropOffer();
      // 前のコードでつなぎに来た相手も閉じる(待てる要求は 1 つ)
      this.pending?.link.close();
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
      this.listener = listener;
      this.offering = {
        offer: new remote.Offer({ code, expiresAt }),
        cancelExpiry: this.d.after(remote.codeLifetimeMs, () => this.dropOffer()),
      };
      this.changed();
    });
  }

  // 相手の PC が許可して、hello を受けるまで待つ。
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
    // オフのあとは接続を開かないので、鍵はある
    const own = this.d.transport.fingerprint(this.ensureIdentity());
    // 合言葉が合ったら、許可を待つ接続として覚える。start の中で呼ばれることもあるので、ここで包む
    const watched: Side =
      side.kind === "joiner"
        ? side
        : {
            ...side,
            consume: () => {
              this.pending = { link, fingerprint };
              side.consume();
            },
          };
    // つながるまでは無い
    let exchange: Exchange | undefined;
    const link: Link = new Link(conn, watched, {
      name: this.d.name,
      after: this.d.after,
      onPaired: () => {
        this.waiting.add(link);
        this.changed();
      },
      onRequest: (name) => {
        if (this.pending?.link !== link) return;
        const id = String(++this.requests);
        this.pending.request = new remote.Request({ id, name, fingerprint, receivedAt: this.d.now() });
        this.changed();
        this.announce(id);
      },
      onHello: (name, operations) => {
        this.waiting.delete(link);
        if (this.pending?.link === link) this.pending = undefined;
        exchange = new Exchange(
          {
            send: (m) => link.tell(m),
            after: this.d.after,
            catalog: this.d.catalog,
            onChanged: () => this.d.publisher.publish({ type: "RemoteTasksChanged", peer: fingerprint }),
          },
          operations,
        );
        this.add(fingerprint, { name, link, host: side.kind === "host" ? own : fingerprint, exchange });
        // 接続が入れ替わっても相手の id は同じで、こちらが頼むまで changed も来ないので、画面に一覧を取り直させる
        if (this.peers.get(fingerprint)?.link === link) {
          this.d.publisher.publish({ type: "RemoteTasksChanged", peer: fingerprint });
        }
        onOpen?.();
      },
      onMessage: (m) => exchange?.receive(m),
      onEnd: (reason) => {
        exchange?.close();
        this.links.delete(link);
        let changed = this.waiting.delete(link);
        if (this.pending?.link === link) {
          changed ||= this.pending.request !== undefined;
          this.pending = undefined;
        }
        if (this.peers.get(fingerprint)?.link === link) {
          this.peers.delete(fingerprint);
          changed = true;
        }
        if (changed) this.changed();
        // つながったあとなら、待っている側はもう終わっているので何も起きない。
        // 2 台が同時に入れると片方は閉じられるので、その相手とつながっていれば失敗にしない
        if (this.peers.has(fingerprint)) onOpen?.();
        else onFail?.(reason);
      },
    });
    this.links.add(link);
    link.start();
  }

  // つながった相手を一覧に入れる。同じ相手の接続があれば、片方を閉じる。
  private add(fingerprint: remote.Fingerprint, peer: Peer): void {
    const old = this.peers.get(fingerprint);
    if (old !== undefined && !remote.replaces(old.host, peer.host)) {
      peer.link.close();
      this.changed();
      return;
    }
    // Map の順がつながった順になるように、入れ直す
    this.peers.delete(fingerprint);
    this.peers.set(fingerprint, peer);
    old?.link.close();
    // 同じ相手からの、許可していない要求は閉じる。入れた側として待っている接続は閉じない
    if (this.pending?.fingerprint === fingerprint) this.pending.link.close();
    this.changed();
  }

  private dropOffer(): void {
    const offering = this.offering;
    if (offering === undefined) return;
    this.offering = undefined;
    offering.cancelExpiry();
    this.closeUnneededListener();
    this.changed();
  }

  // 待ち受けが要るかは、ここだけで決める。
  private needsListener(): boolean {
    return this.offering !== undefined;
  }

  private closeUnneededListener(): void {
    if (this.needsListener()) return;
    this.listener?.close();
    this.listener = undefined;
  }

  // いまの世代。オフなら投げる。
  private generationIfOn(): number {
    if (!this.on) throw off();
    this.checkAvailable();
    return this.generation;
  }

  private checkAvailable(): void {
    if (this.d.unavailable !== undefined) throw new ConflictError(this.d.unavailable);
  }

  private check(generation: number): void {
    if (generation !== this.generation) throw off();
  }

  private ensureIdentity(): Identity {
    this.identity ??= this.d.transport.createIdentity();
    return this.identity;
  }

  // 窓が前に無ければ通知する。失敗しても、要求と接続はそのままにする。
  private announce(id: string): void {
    try {
      if (!this.d.focused()) this.d.notify(id);
    } catch (e) {
      console.warn("リモート接続の通知を出せません", { err: errorText(e) });
    }
  }

  private changed(): void {
    this.d.publisher.publish({ type: "RemoteChanged" });
  }
}
