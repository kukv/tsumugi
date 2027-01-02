// 別の PC の tsumugi とつなぐ。接続コード、許可を待つ要求、相手の一覧、つなぎ直し、鍵の再作成、オンとオフを持つ。
// 鍵と覚えた相手は keeper.ts が持つ。ログに、鍵、合言葉、コード、名前、アドレス、指紋を出さない。
//
// 状態は同期の区間で変える。
// 待ちから戻ったら世代を見て、終わっていれば(オフか鍵の再作成)、開いたものを閉じて、終わった理由を投げる。
import { ConflictError, errorText, NotFoundError, ValidationError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { Event, Publisher } from "../events";
import { Serial } from "../internal/serial";
import type { RemoteSwitch } from "../settings/remoteswitch";
import { Backoff } from "./backoff";
import type { Catalog } from "./catalog";
import { Claim } from "./claim";
import { Exchange, notConnected, type Sending } from "./exchange";
import { Inbox, Refused } from "./inbox";
import { Keeper } from "./keeper";
import { type ExchangeMessage, Link, refused, type Side } from "./link";
import type { Lock, Repository } from "./repository";
import type { Conn, Identity, Transport } from "./transport";

// dial を始めてから、TLS がつながるまでの上限。
const dialMs = 10_000;
// 送信が届いてから、記録するまでの上限。送った側が返事を待つ時間より短くして、遅れて届くのを防ぐ
const sendDeadlineMs = 20_000;

const off = () => new ConflictError("リモート接続がオフです");
const renewed = () => new ConflictError("鍵を再作成したので、中断しました");
const renewFailed = "鍵を再作成できませんでした。もう一度試してください";
const noKey = "この PC の鍵はまだありません";
const unreachable = () =>
  new ConflictError("相手の PC に届きません。アドレスと、相手の PC の接続コードがまだ有効かを確かめてください");
const mismatched = () => new ConflictError("接続コードを作成した PC と違います。アドレスを確かめてください");
const gone = () => new ConflictError("この要求はもうありません");

const usedByOther =
  "この PC で、別の tsumugi がリモート接続を使っています。そちらを終えると、1 分ほどで使えるようになります";
const unreadable = "この PC の鍵か、覚えた相手の記録を読めないので、リモート接続を使えません。ほかの機能は使えます";
const keyNotSaved = "この PC の鍵を保存できなかったので、つなげません。もう一度試してください";
const notSavedOnApprove = "相手を保存できなかったので、まだつながっていません。もう一度「許可」を押してください";
const notSavedOnConnect = "相手を保存できなかったので、切断しました。新しい接続コードでやり直してください";
const rejectedHere = () => new ConflictError("この相手の許可を断ったので、つなぎません");
const notRemoved = "切断しましたが、取り消しを保存できませんでした。もう一度「取り消す」を押してください";
const moved =
  "覚えているアドレスで、別の PC が応答しました。相手のアドレスが変わったときは「アドレスを変更」で直してください。相手が鍵を再作成したときは、取り消してから新しい接続コードでつないでください";
const notChangeable = () => new ConflictError("この相手のアドレスは変更できません");
const addressNotSaved = "アドレスを保存できませんでした。もう一度試してください";
const notAllowable = () => new ConflictError("この相手の送信の許可は変更できません");
const sendNotSaved = "送信の許可を保存できませんでした。もう一度試してください";
const sendOffNotSaved =
  "いまは送信を止めています。保存できなかったので、このまま tsumugi を開き直すと許可に戻ります。もう一度試してください";

export type Deps = {
  readonly transport: Transport;
  readonly catalog: Catalog;
  readonly publisher: Publisher;
  readonly now: () => Date;
  readonly random: (bytes: number) => Uint8Array;
  readonly name: string; // この PC の名前
  readonly operations: readonly remote.Operation[]; // この PC が許し、頼む操作
  readonly after: (ms: number, fn: () => void) => () => void; // 戻り値で取り消す
  readonly focused: () => boolean; // アプリの窓が前面か
  // 許可を待つ要求が来たことを、OS の通知で知らせる。id は要求の id
  readonly notify: (id: string) => void;
  // 鍵を置けない理由。あれば、オンでも錠も鍵も触らず、待ち受けも接続もせず、この文で断る
  readonly unavailable: string | undefined;
  readonly repository: Repository;
  readonly lock: Lock;
};

export type Status = {
  readonly code: string | undefined;
  readonly addresses: readonly { readonly name: string; readonly address: string }[]; // コードが無ければ 0 件
  readonly peers: readonly {
    readonly fingerprint: remote.Fingerprint;
    readonly name: string;
    readonly number: string; // 相手の確認番号
    readonly address: remote.Address | undefined; // つなぎに行くアドレス。この PC がコードを入れた相手だけにある
    readonly connected: boolean;
    readonly problem: string | undefined; // つながらない理由
    readonly canListTasks: boolean; // 相手のタスクの一覧を頼めるか。切れていれば false
    readonly canReadTimeline: boolean; // 相手の会話を頼めるか。切れていれば false
    readonly canSend: boolean; // 相手に 1 通送れるか。切れていれば false
    readonly acceptsSend: boolean; // この相手からの送信を、この PC が許しているか
  }[]; // 覚えた順
  // この PC の許可を待つ要求
  readonly request: { readonly id: string; readonly name: string; readonly number: string } | undefined;
  // 相手の PC の許可を待つ間の、この PC の確認番号
  readonly waitingNumber: string | undefined;
  // オンなのにリモート接続を使えない理由
  readonly blocked: string | undefined;
  // 覚えた相手を待ち受けられない理由
  readonly listenError: string | undefined;
  // 鍵を再作成できる(鍵があるか、記録を読めない)
  readonly canRenewKey: boolean;
};

const idle: Status = {
  code: undefined,
  addresses: [],
  peers: [],
  request: undefined,
  waitingNumber: undefined,
  blocked: undefined,
  listenError: undefined,
  canRenewKey: false,
};

// オンからオフか鍵の再作成まで。cut は終わった理由で、続いている間は無い
type Generation = { cut?: () => ConflictError };

// 出しているコードと、その期限のタイマー。
type Offering = {
  readonly offer: remote.Offer;
  readonly cancelExpiry: () => void;
};

// つながっている接続。host はコードを出した側の指紋。since はつながった時刻
type Connected = {
  readonly link: Link;
  readonly host: remote.Fingerprint;
  readonly since: number;
  readonly exchange: Exchange;
};

// 出した側で、合言葉が合ってからつながるまでの接続。request は、入れた側の hello を受けたあとにある。
type Pending = {
  readonly link: Link;
  readonly fingerprint: remote.Fingerprint;
  request?: remote.Request;
  // 許可した相手を保存している間の結果
  approving?: Promise<void>;
};

// 断るか取り消した印。cleared になるまで、その相手を覚えていないのと同じに扱う
type Distrust = {
  // それより前に始めた接続を閉じる理由
  readonly reason: () => ConflictError;
  // removing は記録を消している途中、failed は消せなかった
  state: "removing" | "failed" | "cleared";
};

// 覚えた相手へのつなぎ直し。cancel は、いま待っているタイマーか、つなぎかけを止める(無ければ何もしていない)
type Rejoin = { readonly backoff: Backoff; cancel?: (() => void) | undefined };

// つながった接続の、頼む側と答える側を作る
type Attach = () => Exchange;

type Events = {
  readonly hello: (link: Link, name: string, attach: Attach) => void;
  readonly end?: (reason: ConflictError, problem: string | undefined) => void;
};

export class Service implements RemoteSwitch {
  private readonly d: Deps;
  private readonly keeper: Keeper;
  private on = false;
  // close のあとは、start しても動かさない
  private closed = false;
  // stop と鍵の再作成のたびに取り替える
  private generation: Generation = {};
  // 走っている鍵の再作成。stop で忘れる(オンにし直したあとの呼び出しは、前の結果を待たない)
  private renewal: Promise<void> | undefined;
  // 錠を取って読み込む仕事。reject しない
  private loading: Promise<void> = Promise.resolve();
  private blocked: string | undefined;
  private listenError: string | undefined;
  private cancelLockRetry: (() => void) | undefined;
  private readonly lockBackoff = new Backoff();
  private offering: Offering | undefined;
  // コードより長く開くことがあるので、コードとは別に持つ
  private listener: { close(): void } | undefined;
  private cancelListenRetry: (() => void) | undefined;
  private readonly listenBackoff = new Backoff();
  // 照合の前のものも含む、生きている接続と、その相手の指紋
  private readonly links = new Map<Link, remote.Fingerprint>();
  private readonly connected = new Map<remote.Fingerprint, Connected>();
  private readonly problems = new Map<remote.Fingerprint, string>();
  private readonly rejoins = new Map<remote.Fingerprint, Rejoin>();
  // 相手ごとの、最後に読んでいた会話のエージェント。接続が替わっても残し、取り直しを促す
  private readonly reading = new Map<remote.Fingerprint, string>();
  // 手でコードを入れてつないでいる数。その間、同じ相手には自動でつなぎに行かない
  private readonly manual = new Map<remote.Fingerprint, number>();
  // 相手ごとの、最後に断るか取り消した印。印が替わっていれば、その前に始めた接続だと分かる。
  // 消せなかった印は、アプリを終えるまで残る(stop では消さない)
  private readonly distrusts = new Map<remote.Fingerprint, Distrust>();
  // 相手ごとの、送信の許可をオフにした印。記録より優先する。オフを呼ぶたびに替え、後ろで呼んだオフかオンを
  // 保存できたら消す。保存できなかった印は、アプリを終えるまで残る(stop では消さない)
  private readonly sendOffs = new Map<remote.Fingerprint, object>();
  // 相手からの送信の受け付け。つなぎ直しても、オフにしても残る
  private readonly inbox: Inbox;
  // コードは 1 回しか使えず、作り直すと閉じるので、1 つだけ
  private pending: Pending | undefined;
  // 入れた側で、相手の PC の許可を待っている接続
  private readonly waiting = new Set<Link>();
  // 要求の id。同じ相手の古い画面から、新しい要求を許可しないように、要求ごとに変える
  private requests = 0;
  // 待っている dial を取り消す関数
  private readonly dials = new Set<() => void>();
  // listen は、この 1 本に並べる
  private readonly listening = new Serial();
  // 最後に知らせた状態
  private published = JSON.stringify(idle);

  constructor(d: Deps) {
    this.d = d;
    this.keeper = new Keeper(d.repository, d.lock);
    this.inbox = new Inbox(d.now, (fingerprint) => this.requireSendAllowed(fingerprint));
  }

  // オンにして、錠を取り、覚えた相手を読み始める。鍵は作らない。
  start(): void {
    if (this.on || this.closed) return;
    this.on = true;
    if (this.d.unavailable !== undefined) {
      this.blocked = this.d.unavailable;
      this.changed();
      return;
    }
    this.loading = this.load(this.generation);
  }

  isOn(): boolean {
    return this.on;
  }

  // 待ち受け、接続、タイマー、コード、つなぎ直しをこの場で全部捨てる。錠は、保存が終わってから外す。
  stop(): void {
    this.on = false;
    this.renewal = undefined;
    this.drop(
      off,
      () => this.keeper.close(),
      (link) => link.close(off()),
    );
  }

  // stop と鍵の再作成で共有する。世代を終え、途中のものと接続を全部捨てる。錠はここでは外さない。
  // release は持っている記録を手放す。つなぎかけや接続を閉じると maintain が呼ばれるので、それより先に呼ぶ。
  private drop<T>(cut: () => ConflictError, release: () => T, end: (link: Link) => void): T {
    this.generation.cut = cut;
    this.generation = {};
    const released = release();
    this.blocked = undefined;
    this.listenError = undefined;
    this.cancelLockRetry?.();
    this.cancelListenRetry?.();
    this.cancelListenRetry = undefined;
    this.lockBackoff.reset();
    this.listenBackoff.reset();
    for (const rejoin of this.rejoins.values()) this.cancelRejoin(rejoin);
    this.rejoins.clear();
    this.problems.clear();
    this.reading.clear();
    this.connected.clear();
    this.dropOffer();
    this.closeUnneededListener();
    for (const cancel of this.dials) cancel();
    for (const link of this.links.keys()) end(link);
    this.changed();
    return released;
  }

  // アプリを終えるときの stop。
  close(): void {
    this.closed = true;
    this.stop();
  }

  // stop のあとで残っている仕事(途中の listen、保存、錠を外すこと)が終わるのを待つ。reject しない。
  async settled(): Promise<void> {
    await this.listening.run(async () => {});
    await this.keeper.settled();
  }

  status(): Status {
    if (!this.on) return idle;
    // スリープなどで期限のタイマーが遅れるので、時刻でも見る
    const offer = this.offering?.offer;
    const code = offer === undefined || offer.expired(this.d.now()) ? undefined : remote.formatCode(offer.code);
    const request = this.pending?.request;
    const identity = this.keeper.identity;
    return {
      code,
      addresses: code === undefined ? [] : this.d.transport.addresses(),
      // 記録を消せていない相手も出す(もう一度取り消せるように)
      peers: this.keeper.peers().map(({ fingerprint, name }) => ({
        fingerprint,
        name,
        number: remote.confirmationNumber(fingerprint),
        address: this.known(fingerprint)?.address,
        connected: this.connected.has(fingerprint),
        problem: this.distrusts.get(fingerprint)?.state === "failed" ? notRemoved : this.problems.get(fingerprint),
        canListTasks: this.connected.get(fingerprint)?.exchange.canListTasks ?? false,
        canReadTimeline: this.connected.get(fingerprint)?.exchange.canReadTimeline ?? false,
        canSend: this.connected.get(fingerprint)?.exchange.canSend ?? false,
        acceptsSend: this.acceptsSend(fingerprint),
      })),
      request:
        request === undefined || request.expired(this.d.now())
          ? undefined
          : { id: request.id, name: request.name, number: request.number },
      waitingNumber:
        this.waiting.size === 0 || identity === undefined
          ? undefined
          : remote.confirmationNumber(this.d.transport.fingerprint(identity)),
      blocked: this.blocked,
      listenError: this.listenError,
      canRenewKey: this.canRenewKey,
    };
  }

  private get canRenewKey(): boolean {
    return this.keeper.identity !== undefined || this.blocked === unreadable;
  }

  // この PC の鍵と覚えた相手を消して、空から始める。新しい鍵は、次に接続コードを作るか入れるときにできる。
  // 走っている間の呼び出しは、同じ結果を待つ。
  // 消せなかった失敗は ConflictError に包む。素通しすると internal になり、もう一度試せばよいことが画面に出ない。
  renewKey(): Promise<void> {
    if (this.renewal !== undefined) return this.renewal;
    const renewal = this.renew(this.generation).finally(() => {
      if (this.renewal === renewal) this.renewal = undefined;
    });
    this.renewal = renewal;
    return renewal;
  }

  private async renew(generation: Generation): Promise<void> {
    if (!this.on) throw off();
    await this.loading;
    this.check(generation);
    if (!this.canRenewKey) throw new ConflictError(this.blocked ?? noKey);
    // ここから loading に入れるまで await を挟まない
    const reset = this.drop(
      renewed,
      () => this.keeper.reset(),
      (link) => link.revoke(renewed()),
    );
    const next = this.generation;
    let cleared = false;
    this.loading = reset
      .then(
        (result) => {
          cleared = result === "cleared";
        },
        (e: unknown) => console.warn("リモート接続の鍵と相手の記録を消せません", { err: errorText(e) }),
      )
      // オフになっていたら読まない(オフなのに錠を取ってしまう)。消せなくても、残ったものを読み直す
      .then(() => (next === this.generation ? this.load(next) : undefined));
    await this.loading;
    if (cleared) return;
    // 途中でオフになっていても、世代は見ない。オフの文で終わると、鍵と記録が残ったことが分からない
    throw new ConflictError(this.blocked === usedByOther ? usedByOther : renewFailed);
  }

  // つながっている相手のタスクの一覧を頼む。
  async tasks(fingerprint: remote.Fingerprint): Promise<remote.SharedWorkspace[]> {
    const peer = this.connected.get(fingerprint);
    if (peer === undefined) throw notConnected();
    return peer.exchange.tasks();
  }

  // つながっている相手の会話を頼む。agentId は相手の PC のエージェントの ID。
  async timeline(fingerprint: remote.Fingerprint, agentId: string): Promise<remote.SharedTimeline> {
    remote.checkAgentID(agentId);
    const peer = this.connected.get(fingerprint);
    if (peer === undefined) throw notConnected();
    if (peer.exchange.canReadTimeline) this.reading.set(fingerprint, agentId);
    return peer.exchange.timeline(agentId);
  }

  // つながっている相手のエージェントに 1 通送る。unknown は、届いたか分からない。届いていないと分かれば投げる。
  async send(
    fingerprint: remote.Fingerprint,
    agentId: string,
    text: string,
    sendId: string,
  ): Promise<"sent" | "unknown"> {
    remote.checkAgentID(agentId);
    remote.checkSend(text, sendId);
    const peer = this.connected.get(fingerprint);
    if (peer === undefined) throw notConnected();
    return peer.exchange.send(agentId, text, sendId);
  }

  // この PC の出来事を受けて、一覧と会話が変わったことを相手に知らせる。待たず、投げない。
  publish(e: Event): void {
    switch (e.type) {
      case "TaskChanged":
      case "TaskListChanged":
      case "AgentStatusChanged":
        for (const p of this.connected.values()) p.exchange.markTasks();
        return;
      case "AgentEventAppended":
        for (const p of this.connected.values()) p.exchange.markTimeline(e.agent.toString());
        return;
      case "AgentActivitiesChanged":
      case "RemoteChanged":
      case "RemoteTasksChanged":
      case "RemoteTimelineChanged":
        return;
      default:
        e satisfies never;
    }
  }

  // 許可を待つ要求の相手を覚えてから、つなぐ。保存を待つ間にもう一度呼ぶと、同じ結果を待つ。
  async approve(id: string): Promise<void> {
    const pending = this.requested(id);
    pending.approving ??= this.accepted(pending, this.generation).catch((e: unknown) => {
      // もう一度押せるようにする
      pending.approving = undefined;
      throw e;
    });
    await pending.approving;
  }

  // 断る。どの理由で閉じたかは、相手に伝えない。
  reject(id: string): void {
    const pending = this.requested(id);
    if (pending.approving === undefined) pending.link.close();
    else void this.distrust(pending.fingerprint, rejectedHere, (link) => link.close(rejectedHere()));
  }

  // 覚えた相手を取り消す。接続とつなぎ直しは、呼んだ区間で止める。記録を消せなければ投げる。
  async revoke(fingerprint: remote.Fingerprint): Promise<void> {
    if (!this.on) throw off();
    if (this.blocked !== undefined) throw new ConflictError(this.blocked);
    const removed = await this.distrust(fingerprint, gone, (link) => link.revoke(gone()));
    if (!removed) throw new ConflictError(notRemoved);
  }

  // 覚えた相手のアドレスだけを直し、新しいアドレスへすぐつなぎに行く。つながっている接続は切らない。
  // 保存の失敗は ConflictError に包む。素通しすると internal になり、もう一度試せばよいことが画面に出ない。
  async changeAddress(fingerprint: remote.Fingerprint, address: remote.Address): Promise<void> {
    const generation = await this.ready();
    if (this.known(fingerprint)?.address === undefined) throw notChangeable();
    const before = this.distrusts.get(fingerprint);
    // Repository も ConflictError を投げうるので、自分の断りは種類ではなく、この印で見分ける
    let turnedDown = false;
    try {
      await this.keeper.save(fingerprint, (old) => {
        // 保存の順を待つ間に、取り消されていることがある
        if (old?.address === undefined || this.distrusted(fingerprint)) {
          turnedDown = true;
          throw notChangeable();
        }
        return this.keepOff(remote.changeAddress(old, address));
      });
    } catch (e) {
      this.check(generation);
      if (turnedDown) throw e;
      console.warn("リモート接続の相手のアドレスを保存できません", { err: errorText(e) });
      // 取り消されていれば、もう一度試しても直せないので、その理由を出す
      throw this.cutSince(fingerprint, before) ?? new ConflictError(addressNotSaved);
    }
    this.check(generation);
    // 保存を待つ間に断るか取り消した相手の記録は、この保存の後ろで消える
    const cut = this.cutSince(fingerprint, before);
    if (cut !== undefined) throw cut;
    this.problems.delete(fingerprint);
    const rejoin = this.rejoins.get(fingerprint);
    if (rejoin !== undefined) {
      // 外してから止める。逆にすると、止めたつなぎかけの onEnd が呼ぶ maintain が、捨てる側にタイマーを付ける
      this.rejoins.delete(fingerprint);
      this.cancelRejoin(rejoin);
    }
    this.maintain();
    this.changed();
  }

  // 相手からの送信の許可を変える。オフは保存を待たずに呼んだ区間で効き、オンは保存できてから効く。
  // 保存の失敗は ConflictError に包む(changeAddress と同じ)。
  async setSend(fingerprint: remote.Fingerprint, allow: boolean): Promise<void> {
    const before = this.distrusts.get(fingerprint);
    // 保存を待つ間に後ろでオフを呼ぶと印が替わるので、前に呼んだオンは印を消せない
    let mark = this.sendOffs.get(fingerprint);
    if (!allow) {
      mark = {};
      this.sendOffs.set(fingerprint, mark);
      this.changed();
    }
    const generation = await this.ready();
    if (this.known(fingerprint) === undefined) throw notAllowable();
    // Repository も ConflictError を投げうるので、自分の断りは種類ではなく、この印で見分ける
    let turnedDown = false;
    try {
      await this.keeper.save(fingerprint, (old) => {
        // 保存の順を待つ間に、取り消されていることがある
        if (old === undefined || this.distrusted(fingerprint)) {
          turnedDown = true;
          throw notAllowable();
        }
        return remote.allowSend(old, allow);
      });
    } catch (e) {
      this.check(generation);
      if (turnedDown) throw e;
      console.warn("リモート接続の相手の送信の許可を保存できません", { err: errorText(e) });
      // 取り消されていれば、もう一度試しても直せないので、その理由を出す
      throw this.cutSince(fingerprint, before) ?? new ConflictError(allow ? sendNotSaved : sendOffNotSaved);
    }
    // 後ろに並んだ保存の merge より先に消すので、keeper.save を await したあと、ほかを挟まない
    // (Keeper.save が並びの Promise をそのまま返すことにも頼る)
    if (this.sendOffs.get(fingerprint) === mark) this.sendOffs.delete(fingerprint);
    this.check(generation);
    // 保存を待つ間に断るか取り消した相手の記録は、この保存の後ろで消える
    const cut = this.cutSince(fingerprint, before);
    if (cut !== undefined) throw cut;
    this.changed();
  }

  private requireSendAllowed(fingerprint: remote.Fingerprint): void {
    if (!this.acceptsSend(fingerprint)) throw new Refused("denied");
  }

  // 相手から届いた 1 通を受け付ける。断るときは Refused を投げる。文、名前、エラーの文はログに出さない。
  private async acceptSend(fingerprint: remote.Fingerprint, s: Sending): Promise<void> {
    // 画面に出る文と、エージェントに渡る文を同じにする。
    // 見える文字があることは通信の側で確かめ済みで、ここで除くのは見えない文字だけなので、空かは確かめ直さない
    const text = remote.sentText(s.text);
    const elapsed = () => this.d.now().getTime() - s.receivedAt.getTime();
    const claim = new Claim();
    // 起動の前と記録の直前に呼ばれるので、同期で確かめる
    const admit = (stage: "start" | "record") => {
      // 閉じた接続には、理由を返さない(Exchange が何も送らない)
      if (s.closed()) throw new Refused("failed");
      this.requireSendAllowed(fingerprint);
      // スリープなどで打ち切りの時計が遅れるので、時刻でも打ち切る
      if (elapsed() > sendDeadlineMs) claim.expire();
      // 記録してよいことを取るのは、ほかの確かめを全部通ったあと
      if (stage === "record" ? !claim.admit() : claim.expired) throw new Refused("busy");
    };
    const target = async () => remote.openAgent(await this.d.catalog.tasks(), s.agent);
    // 打ち切ったあとも裏で続くので、失敗はここで受けて、理由を区分に直す
    const received = async () => {
      try {
        return await this.inbox.accept(
          fingerprint,
          s.sendId,
          async () => {
            const id = await target();
            if (id === undefined) throw new Refused("not_found");
            // 相手がその場で名乗った名前ではなく、覚えた名前を添える
            const peer = this.known(fingerprint);
            if (peer === undefined) throw new Refused("denied");
            return this.d.catalog.send(id, { text, via: remote.cleanName(peer.name), admit });
          },
          (messageID) =>
            claim.reread(async () => {
              const id = await target();
              if (id === undefined) throw new Refused("not_found");
              return this.d.catalog.hasMessage(id, messageID);
            }),
          () => claim.admitted,
        );
      } catch (e) {
        if (e instanceof Refused) throw e;
        console.warn("相手の PC からの送信を受け付けられません", { err: e instanceof Error ? e.name : typeof e });
        if (e instanceof ConflictError) throw new Refused("unavailable");
        throw new Refused(e instanceof NotFoundError ? "not_found" : "failed");
      }
    };
    // 起動が終わらなくても、この接続の次の頼みに答えられるように、返事は打ち切る。裏の処理は止めない
    let cancel = () => {};
    const deadline = new Promise<"busy" | "uncertain">((resolve) => {
      cancel = this.d.after(Math.max(0, sendDeadlineMs - elapsed()), () => resolve(claim.expire()));
    });
    let outcome: "accepted" | "busy" | "uncertain";
    try {
      outcome = await Promise.race([received(), deadline]);
    } finally {
      cancel();
    }
    if (outcome !== "accepted") throw new Refused(outcome);
  }

  private requested(id: string): Pending {
    const pending = this.pending;
    if (pending?.request?.id !== id) throw gone();
    // スリープなどで期限のタイマーが遅れるので、時刻でも見る
    if (pending.request.expired(this.d.now())) {
      pending.link.close();
      throw gone();
    }
    return pending;
  }

  // 保存できてから hello を返す。
  private async accepted(pending: Pending, generation: Generation): Promise<void> {
    const request = pending.request;
    if (request === undefined) throw gone();
    const fingerprint = pending.fingerprint;
    const before = this.distrusts.get(fingerprint);
    try {
      await this.saveIssued(fingerprint, request.name);
    } catch (e) {
      this.check(generation);
      if (this.pending !== pending) throw gone();
      console.warn("リモート接続の相手を保存できません", { err: errorText(e) });
      throw new ConflictError(notSavedOnApprove);
    }
    const cut = this.cutSince(fingerprint, before) !== undefined;
    // 保存を待つ間に断るか取り消したときは、記録が消えるのを待つ
    if (cut) await this.keeper.settled();
    this.check(generation);
    const expired = request.expired(this.d.now());
    if (expired) pending.link.close();
    // 前に断るか取り消した相手でも、新しい許可で覚え直せた
    if (!cut) this.trustAgain(fingerprint);
    const alive = !expired && !cut && this.pending === pending;
    if (alive) pending.link.approve();
    this.maintain();
    this.changed();
    if (!alive) throw gone();
  }

  // 覚えた相手のうち、断っても取り消してもいないもの。
  private peers(): readonly remote.KnownPeer[] {
    return this.keeper.peers().filter((p) => !this.distrusted(p.fingerprint));
  }

  private known(fingerprint: remote.Fingerprint): remote.KnownPeer | undefined {
    return this.distrusted(fingerprint) ? undefined : this.keeper.find(fingerprint);
  }

  // オフの印がある相手は、許可のほかを保存するときにもオフを書く(開き直してもオンに戻らないように)。
  // 保存の順が来たところ(merge の中)で呼ぶ
  private keepOff(p: remote.KnownPeer): remote.KnownPeer {
    return this.sendOffs.has(p.fingerprint) ? remote.allowSend(p, false) : p;
  }

  // この相手からの送信を受け付けるか。覚えていて、断っても取り消してもおらず、オフの印が無く、記録がオン。
  private acceptsSend(fingerprint: remote.Fingerprint): boolean {
    return this.known(fingerprint)?.acceptsSend === true && !this.sendOffs.has(fingerprint);
  }

  private distrusted(fingerprint: remote.Fingerprint): boolean {
    const distrust = this.distrusts.get(fingerprint);
    return distrust !== undefined && distrust.state !== "cleared";
  }

  private trustAgain(fingerprint: remote.Fingerprint): void {
    const distrust = this.distrusts.get(fingerprint);
    if (distrust !== undefined) distrust.state = "cleared";
  }

  // before を読んだあとに断るか取り消していれば、その接続を閉じる理由
  private cutSince(fingerprint: remote.Fingerprint, before: Distrust | undefined): ConflictError | undefined {
    const distrust = this.distrusts.get(fingerprint);
    return distrust === before ? undefined : distrust?.reason();
  }

  // 断るか取り消した。その場で覚えていないのと同じにして、end で接続を全部閉じ、記録を役ごと消す。
  // 返すのは、消せたか。reject しない。
  private distrust(
    fingerprint: remote.Fingerprint,
    reason: () => ConflictError,
    end: (link: Link) => void,
  ): Promise<boolean> {
    const distrust: Distrust = { reason, state: "removing" };
    this.distrusts.set(fingerprint, distrust);
    // 走っている保存の後ろに並ぶ。このあとオフにしても、錠を外す前に消える
    const removal = this.keeper.remove(fingerprint).then(
      () => {
        // あとでもう一度断るか取り消していれば、その印は変わらない
        distrust.state = "cleared";
        this.changed();
        return true;
      },
      (e: unknown) => {
        console.warn("リモート接続の相手の記録を消せません", { err: errorText(e) });
        // 覚え直しの保存はこの消去の後ろに並ぶので、ここより先に cleared にはならない
        distrust.state = "failed";
        this.changed();
        return false;
      },
    );
    // つなぎかけは links に無いので、ここで止める
    const rejoin = this.rejoins.get(fingerprint);
    if (rejoin !== undefined) this.cancelRejoin(rejoin);
    this.problems.delete(fingerprint);
    this.reading.delete(fingerprint);
    for (const [link, peer] of this.links) if (peer === fingerprint) end(link);
    this.maintain();
    this.changed();
    return removal;
  }

  // 断るか取り消して消せずに残った記録は、役を引き継がない。
  private saveIssued(fingerprint: remote.Fingerprint, name: string): Promise<void> {
    return this.keeper.save(fingerprint, (old) =>
      this.keepOff(remote.withIssued(this.distrusted(fingerprint) ? undefined : old, fingerprint, name)),
    );
  }

  // 前のコードを捨てて、新しいコードで待ち受ける。
  async issueCode(): Promise<void> {
    const generation = await this.ready();
    await this.listening.run(async () => {
      this.check(generation);
      const identity = await this.identity(generation);
      // 覚えた相手のためでなければ、前の待ち受けはここで閉じる
      this.dropOffer();
      // 前のコードでつなぎに来た相手も閉じる(待てる要求は 1 つ)
      this.pending?.link.close();
      const opened = () => {
        const code = remote.newCode(this.d.transport.fingerprint(identity), this.d.random(16));
        const expiresAt = new Date(this.d.now().getTime() + remote.codeLifetimeMs);
        this.offering = {
          offer: new remote.Offer({ code, expiresAt }),
          cancelExpiry: this.d.after(remote.codeLifetimeMs, () => this.dropOffer()),
        };
        this.changed();
      };
      // 鍵ができて待ち受けに失敗しても、再作成できるようになったことは知らせる
      await this.listen(generation, identity, opened).finally(() => this.changed());
    });
  }

  // 相手の PC が許可して、hello を受け、相手を覚えるまで待つ。
  async connect(to: remote.Address, code: remote.Code): Promise<void> {
    const before = this.distrusts.get(code.fingerprint);
    const generation = await this.ready();
    const identity = await this.identity(generation);
    // 鍵ができると、再作成できるようになる
    this.changed();
    const fingerprint = code.fingerprint;
    if (fingerprint === this.d.transport.fingerprint(identity)) {
      throw new ValidationError("この PC で作成した接続コードです。相手の PC で入力してください");
    }
    this.manual.set(fingerprint, (this.manual.get(fingerprint) ?? 0) + 1);
    const rejoin = this.rejoins.get(fingerprint);
    if (rejoin !== undefined) this.cancelRejoin(rejoin);
    try {
      await this.pair(generation, identity, to, code, before);
    } finally {
      const rest = (this.manual.get(fingerprint) ?? 1) - 1;
      if (rest === 0) this.manual.delete(fingerprint);
      else this.manual.set(fingerprint, rest);
      this.maintain();
    }
  }

  // before は、connect を始めたときの、相手を断るか取り消した印
  private async pair(
    generation: Generation,
    identity: Identity,
    to: remote.Address,
    code: remote.Code,
    before: Distrust | undefined,
  ): Promise<void> {
    const conn = await this.dial(generation, identity, to, new AbortController());
    // dial が返ってからここまでに止められると、この接続は stop が閉じられないので、open と同じ同期の区間で確かめる
    if (generation !== this.generation) conn.close();
    this.check(generation);
    const fingerprint = code.fingerprint;
    if (conn.peer !== fingerprint) {
      conn.close();
      throw mismatched();
    }
    // つなぎかけの間に断るか取り消すと、この接続は閉じられないので、ここで閉じる
    const cut = this.cutSince(fingerprint, before);
    if (cut !== undefined) {
      conn.close();
      throw cut;
    }
    await new Promise<void>((resolve, reject) => {
      let greeted = false;
      this.open(
        conn,
        fingerprint,
        { kind: "joiner", secret: code.secret },
        {
          hello: (link, name, attach) => {
            greeted = true;
            this.paired(generation, link, { fingerprint, name, address: to, attach }, before).then(resolve, reject);
          },
          end: (reason) => {
            if (greeted) return;
            // 取り消しは接続を 1 本ずつ閉じるので、残りがまだつながって見えても失敗にする
            const cut = this.cutSince(fingerprint, before);
            if (cut !== undefined) reject(cut);
            // 2 台が同時に入れると片方は閉じられるので、その相手とつながっていれば失敗にしない
            else if (this.connected.has(fingerprint)) resolve();
            else reject(reason);
          },
        },
      );
    });
    this.check(generation);
  }

  // コードを入れた側で hello を受けた。覚えてから、接続中にする。
  private async paired(
    generation: Generation,
    link: Link,
    peer: {
      readonly fingerprint: remote.Fingerprint;
      readonly name: string;
      readonly address: remote.Address;
      readonly attach: Attach;
    },
    before: Distrust | undefined,
  ): Promise<void> {
    const { fingerprint, name, address, attach } = peer;
    try {
      await this.keeper.save(fingerprint, (old) =>
        this.keepOff(remote.withAddress(this.distrusted(fingerprint) ? undefined : old, fingerprint, name, address)),
      );
    } catch (e) {
      link.close();
      this.check(generation);
      console.warn("リモート接続の相手を保存できません", { err: errorText(e) });
      this.changed();
      throw new ConflictError(notSavedOnConnect);
    }
    this.check(generation);
    this.waiting.delete(link);
    // 保存を待つ間に断るか取り消した相手の記録は、この保存の後ろで消える
    const cut = this.cutSince(fingerprint, before);
    if (cut !== undefined) throw cut;
    this.trustAgain(fingerprint);
    // 保存を待つ間に切れても、覚えたので、あとはつなぎ直す
    if (link.ended) this.changed();
    else this.add(fingerprint, link, fingerprint, attach);
  }

  private async dial(
    generation: Generation,
    identity: Identity,
    to: remote.Address,
    abort: AbortController,
  ): Promise<Conn> {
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
  private accept(generation: Generation, identity: Identity, conn: Conn): void {
    const fingerprint = conn.peer;
    if (generation !== this.generation || fingerprint === undefined) {
      conn.close();
      return;
    }
    if (this.offering?.offer.expired(this.d.now())) {
      this.dropOffer();
      if (!this.needsListener()) {
        conn.close();
        return;
      }
    }
    const own = this.d.transport.fingerprint(identity);
    const side: Side = {
      kind: "host",
      matches: (secret) => this.offering?.offer.accepts(secret, this.d.now()) ?? false,
      consume: () => this.dropOffer(),
      known: () => this.known(fingerprint)?.issued === true,
    };
    this.open(conn, fingerprint, side, {
      hello: (link, _, attach) => {
        if (this.pending?.link === link) this.pending = undefined;
        this.add(fingerprint, link, own, attach);
      },
    });
  }

  private open(conn: Conn, fingerprint: remote.Fingerprint, side: Side, events: Events): Link {
    // 合言葉が合ったら、許可を待つ接続として覚える。start の中で呼ばれることもあるので、ここで包む
    const watched: Side =
      side.kind !== "host"
        ? side
        : {
            ...side,
            consume: () => {
              this.pending = { link, fingerprint };
              side.consume();
            },
          };
    // つながった相手にするまでは無い
    let exchange: Exchange | undefined;
    let theirs: readonly remote.Operation[] = [];
    // 入れた側は、相手を覚えてからつながった相手にする。その間に届いた頼みは、覚えるまで答えない。
    // 相手は頼みを 1 つずつ送り、待ちきれないと次を送るので、持つのは最後の 1 つ
    let early: { readonly m: Extract<ExchangeMessage, { type: "request" }>; readonly at: Date } | undefined;
    const attach: Attach = () => {
      const made = new Exchange(
        {
          send: (m) => link.tell(m),
          after: this.d.after,
          catalog: this.d.catalog,
          now: this.d.now,
          accept: (s) => this.acceptSend(fingerprint, s),
          onChanged: () => this.d.publisher.publish({ type: "RemoteTasksChanged", peer: fingerprint }),
          onTimelineChanged: (agent) =>
            this.d.publisher.publish({ type: "RemoteTimelineChanged", peer: fingerprint, agent }),
        },
        this.d.operations,
        theirs,
      );
      exchange = made;
      if (early !== undefined) made.receive(early.m, early.at);
      return made;
    };
    const link: Link = new Link(conn, watched, {
      name: this.d.name,
      operations: this.d.operations,
      after: this.d.after,
      onPaired: () => {
        this.waiting.add(link);
        this.changed();
      },
      onRequest: (name) => {
        const pending = this.pending;
        if (pending?.link !== link) return;
        if (this.known(fingerprint) !== undefined) {
          void this.welcome(pending, name, this.generation);
          return;
        }
        const id = String(++this.requests);
        pending.request = new remote.Request({ id, name, fingerprint, receivedAt: this.d.now() });
        this.changed();
        this.announce(id);
      },
      onHello: (name, offered) => {
        theirs = offered;
        events.hello(link, name, attach);
      },
      onMessage: (m) => {
        if (exchange !== undefined) exchange.receive(m);
        else if (m.type === "request") early = { m, at: this.d.now() };
      },
      // 消すのは、この接続の指紋の相手だけ
      onRevoked: () => void this.distrust(fingerprint, refused, (l) => l.close(refused())),
      onEnd: (reason, problem) => {
        exchange?.close();
        this.links.delete(link);
        this.waiting.delete(link);
        if (this.pending?.link === link) this.pending = undefined;
        if (this.connected.get(fingerprint)?.link === link) this.connected.delete(fingerprint);
        events.end?.(reason, problem);
        this.maintain();
        this.changed();
      },
    });
    this.links.set(link, fingerprint);
    link.start();
    return link;
  }

  // 覚えている相手が新しいコードで来た。許可は聞かず、覚え直してからつなぐ。
  private async welcome(pending: Pending, name: string, generation: Generation): Promise<void> {
    const fingerprint = pending.fingerprint;
    const before = this.distrusts.get(fingerprint);
    try {
      await this.saveIssued(fingerprint, name);
    } catch (e) {
      if (generation !== this.generation) return;
      console.warn("リモート接続の相手を保存できません", { err: errorText(e) });
      // 保存を待つ間に断るか取り消した相手には、理由を残さない(覚え直したときに出てしまう)。
      // 前からの接続が生きている相手にも出さない
      if (this.cutSince(fingerprint, before) === undefined && !this.connected.has(fingerprint)) {
        this.problems.set(fingerprint, notSavedOnConnect);
      }
      pending.link.close();
      this.changed();
      return;
    }
    if (this.pending === pending) pending.link.approve();
    this.maintain();
    this.changed();
  }

  // つながった相手にする。同じ相手の接続があれば、片方を閉じる。host はコードを出した側の指紋。
  private add(fingerprint: remote.Fingerprint, link: Link, host: remote.Fingerprint, attach: Attach): void {
    const old = this.connected.get(fingerprint);
    const since = this.d.now().getTime();
    if (old !== undefined && !remote.replaces(old.host, host, since - old.since)) {
      link.close();
    } else {
      this.connected.set(fingerprint, { link, host, since, exchange: attach() });
      old?.link.close();
      this.problems.delete(fingerprint);
      this.rejoinOf(fingerprint).backoff.reset();
      // 同じ相手からの、許可していない要求は閉じる。入れた側として待っている接続は閉じない
      if (this.pending?.fingerprint === fingerprint) this.pending.link.close();
    }
    this.changed();
    // 接続が入れ替わっても相手の id は同じで、こちらが頼むまで changed も来ないので、画面に一覧と会話を取り直させる
    if (this.connected.get(fingerprint)?.link === link) {
      this.d.publisher.publish({ type: "RemoteTasksChanged", peer: fingerprint });
      const agent = this.reading.get(fingerprint);
      if (agent !== undefined) this.d.publisher.publish({ type: "RemoteTimelineChanged", peer: fingerprint, agent });
    }
  }

  // 錠を取って読み込み、覚えた相手を待ち受け、つなぎに行く。reject しない。
  private async load(generation: Generation): Promise<void> {
    let got: "open" | "busy";
    try {
      got = await this.keeper.open();
    } catch (e) {
      if (generation !== this.generation) return;
      console.warn("リモート接続の鍵か相手の記録を読めません", { err: errorText(e) });
      this.blocked = unreadable;
      this.changed();
      return;
    }
    if (generation !== this.generation) return;
    if (got === "busy") {
      this.blocked = usedByOther;
      this.cancelLockRetry = this.d.after(this.lockBackoff.next(), () => {
        this.loading = this.load(generation);
      });
    } else {
      this.blocked = undefined;
      this.lockBackoff.reset();
      this.maintain();
    }
    this.changed();
  }

  // 覚えた相手と出しているコードに合わせて、待ち受けとつなぎ直しを始めるか止める。何度呼んでもよい。
  private maintain(): void {
    if (!this.on) return;
    // 待ち受ける相手がいなくなったら、試し直さず、理由も出さない
    if (!this.hasIssuedPeers()) {
      this.cancelListenRetry?.();
      this.cancelListenRetry = undefined;
      this.listenBackoff.reset();
      this.listenError = undefined;
    }
    this.closeUnneededListener();
    this.listenForPeers();
    for (const peer of this.peers()) {
      if (peer.address === undefined || this.connected.has(peer.fingerprint)) continue;
      const rejoin = this.rejoins.get(peer.fingerprint);
      // 読み込んですぐの 1 回目は待たない
      if (rejoin === undefined) this.rejoin(peer.fingerprint);
      else this.rejoinLater(peer.fingerprint, rejoin);
    }
  }

  private rejoinOf(fingerprint: remote.Fingerprint): Rejoin {
    let rejoin = this.rejoins.get(fingerprint);
    if (rejoin === undefined) {
      rejoin = { backoff: new Backoff() };
      this.rejoins.set(fingerprint, rejoin);
    }
    return rejoin;
  }

  private cancelRejoin(rejoin: Rejoin): void {
    const cancel = rejoin.cancel;
    rejoin.cancel = undefined;
    cancel?.();
  }

  private rejoinLater(fingerprint: remote.Fingerprint, rejoin: Rejoin): void {
    if (rejoin.cancel !== undefined || this.manual.has(fingerprint)) return;
    rejoin.cancel = this.d.after(rejoin.backoff.next(), () => {
      rejoin.cancel = undefined;
      this.rejoin(fingerprint);
    });
  }

  // 覚えたアドレスへ 1 回つなぎに行く。失敗はログに残さない(相手が起きていない間、続くため)。
  private rejoin(fingerprint: remote.Fingerprint): void {
    const address = this.known(fingerprint)?.address;
    const identity = this.keeper.identity;
    if (address === undefined || identity === undefined) return;
    if (this.connected.has(fingerprint) || this.manual.has(fingerprint)) return;
    const rejoin = this.rejoinOf(fingerprint);
    if (rejoin.cancel !== undefined) return;
    const generation = this.generation;
    const abort = new AbortController();
    let link: Link | undefined;
    const cancel = () => {
      abort.abort(off());
      link?.close();
    };
    rejoin.cancel = cancel;
    // 取り消されたあとは何もしない
    const finish = (problem: string | undefined) => {
      if (rejoin.cancel !== cancel) return;
      rejoin.cancel = undefined;
      // 相手から来た接続で、先につながっていることがある
      if (problem === undefined || this.connected.has(fingerprint)) this.problems.delete(fingerprint);
      else this.problems.set(fingerprint, problem);
      this.maintain();
      this.changed();
    };
    this.dial(generation, identity, address, abort)
      .then(
        (conn) => {
          if (rejoin.cancel !== cancel || generation !== this.generation) return conn.close();
          if (conn.peer !== fingerprint) {
            conn.close();
            return finish(moved);
          }
          link = this.open(
            conn,
            fingerprint,
            { kind: "rejoin" },
            {
              hello: (opened, _, attach) => {
                this.add(fingerprint, opened, fingerprint, attach);
                finish(undefined);
              },
              end: (_, problem) => finish(problem),
            },
          );
        },
        () => finish(undefined),
      )
      .catch((e: unknown) => console.warn("リモート接続でつなぎ直せません", { err: errorText(e) }));
  }

  // コードを出して許した相手がいれば待ち受ける。失敗したら間隔をあけて試し直す。
  private listenForPeers(): void {
    if (this.listener !== undefined || this.cancelListenRetry !== undefined || !this.hasIssuedPeers()) return;
    const generation = this.generation;
    void this.listening.run(async () => {
      const identity = this.keeper.identity;
      if (generation !== this.generation || identity === undefined) return;
      if (this.listener !== undefined || this.cancelListenRetry !== undefined || !this.hasIssuedPeers()) return;
      try {
        await this.listen(generation, identity, () => {
          this.closeUnneededListener();
          this.changed();
        });
      } catch (e) {
        // 待ち受けの途中で、待ち受ける相手がいなくなることがある
        if (generation !== this.generation || !this.hasIssuedPeers()) return;
        if (this.listenError === undefined) console.warn("リモート接続で待ち受けられません", { err: errorText(e) });
        this.listenError = errorText(e);
        this.cancelListenRetry = this.d.after(this.listenBackoff.next(), () => {
          this.cancelListenRetry = undefined;
          this.listenForPeers();
        });
        this.changed();
      }
    });
  }

  // 開いていなければ開く。opened は、開いたのと同じ同期の区間で呼ぶ(間に入ると、要らない待ち受けとして閉じられる)。
  // listening の中で呼ぶ。
  private async listen(generation: Generation, identity: Identity, opened: () => void): Promise<void> {
    if (this.listener === undefined) {
      const listener = await this.d.transport
        .listen(identity, (conn) => this.accept(generation, identity, conn))
        .catch((e: unknown) => {
          this.check(generation);
          throw e;
        });
      if (generation !== this.generation) listener.close();
      this.check(generation);
      this.listener = listener;
    }
    this.listenError = undefined;
    this.cancelListenRetry?.();
    this.cancelListenRetry = undefined;
    this.listenBackoff.reset();
    opened();
  }

  private dropOffer(): void {
    const offering = this.offering;
    if (offering === undefined) return;
    this.offering = undefined;
    offering.cancelExpiry();
    this.closeUnneededListener();
    this.changed();
  }

  private hasIssuedPeers(): boolean {
    return this.peers().some((p) => p.issued);
  }

  // 待ち受けが要るかは、ここだけで決める。
  private needsListener(): boolean {
    return this.on && (this.offering !== undefined || this.hasIssuedPeers());
  }

  private closeUnneededListener(): void {
    if (this.needsListener()) return;
    this.listener?.close();
    this.listener = undefined;
  }

  // 読み込みを待ち、使えるならいまの世代を返す。
  private async ready(): Promise<Generation> {
    if (!this.on) throw off();
    const generation = this.generation;
    await this.loading;
    this.check(generation);
    if (this.blocked !== undefined) throw new ConflictError(this.blocked);
    return generation;
  }

  // 終わった世代なら、終わった理由を投げる
  private check(generation: Generation): void {
    if (generation.cut !== undefined) throw generation.cut();
  }

  // この PC の鍵。無ければ作り、保存できてから返す。
  private async identity(generation: Generation): Promise<Identity> {
    let identity: Identity;
    // 同じ読み込みを待つ間に再作成が始まると、下の呼び出しは消したあとの置き場所に鍵を作る
    this.check(generation);
    try {
      identity = await this.keeper.ensureIdentity(() => this.d.transport.createIdentity());
    } catch (e) {
      this.check(generation);
      console.warn("リモート接続の鍵を保存できません", { err: errorText(e) });
      throw new ConflictError(keyNotSaved);
    }
    this.check(generation);
    return identity;
  }

  // 窓が前に無ければ通知する。失敗しても、要求と接続はそのままにする。
  private announce(id: string): void {
    try {
      if (!this.d.focused()) this.d.notify(id);
    } catch (e) {
      console.warn("リモート接続の通知を出せません", { err: errorText(e) });
    }
  }

  // 状態が前に知らせたものと違えば知らせる。
  private changed(): void {
    const next = JSON.stringify(this.status());
    if (next === this.published) return;
    this.published = next;
    this.d.publisher.publish({ type: "RemoteChanged" });
  }
}
