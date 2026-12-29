import { ConflictError, ValidationError } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { Dialer } from "./channel";
import type { Clock, Greeting } from "./deps";
import { dialBox } from "./dial";
import { UnavailableError, UnknownOutcomeError } from "./errors";
import type { Failure } from "./handshake";
import { errorKind } from "./kind";
import type { Mailbox } from "./mailbox";
import { type Codec, type LostReason, type Message, Wire } from "./wire";

const defaultDialLimitMs = 10_000;
const handshakeLimitMs = 10_000;
// 受ける側が結果を覚えている長さと同じ。過ぎたら送り直さない
const resendLimitMs = 10 * 60_000;

export type ConnectorDeps = {
  readonly dialer: Dialer;
  // 相手を確かめ、この先の包み方を返す(handshake.connect)。WSL は確かめずに plainCodec を返す
  readonly authenticate: (
    box: Mailbox,
  ) => Promise<{ readonly ok: true; readonly codec: Codec } | { readonly ok: false; readonly reason: Failure }>;
  // つながるのを待つ上限。省けばほかの PC 向けの既定
  readonly dialLimitMs?: number | undefined;
  readonly clock: Clock;
  readonly greeting: Greeting;
  // 要求の ID。使い回さないこと
  readonly newID: () => string;
  // 許した操作とメッセージだけを通すか。切るのは WSL だけ
  readonly restricted: boolean;
  // ログで相手を見分ける手がかり
  readonly label: string;
  // 状態が変わるたびに呼ぶ。短い切断でも connecting と online を省かずに呼ぶ。version は相手の版で、分からなければ ""。投げないこと
  readonly onState: (state: remote.LinkState, version: string) => void;
  // 相手から届いたメッセージ。投げないこと
  readonly onPush: (name: string, payload: unknown) => void;
};

type Pending = {
  readonly id: string;
  readonly method: string;
  readonly params: unknown;
  readonly access: remote.Access;
  // 最初に送った時刻と、そのときの相手の起動の ID
  readonly sentAt: number;
  readonly boot: string;
  readonly resolve: (result: unknown) => void;
  readonly reject: (e: Error) => void;
  stopExpiry: () => void;
};

// Connector は 1 台の相手とのつながりを保ち、要求を運ぶ。切れたらつなぎ直し、返事を待っていた要求を送り直す。
export class Connector {
  private state: remote.LinkState = "connecting";
  private version = "";
  // 最後に知らせた版。版が違うまま相手が別の版になったときも知らせる
  private toldVersion = "";
  private wire: Wire | undefined;
  private boot = "";
  private failures = 0;
  private readonly pending = new Map<string, Pending>();
  // つなぐのを待っているあいだだけある
  private stopRetry: (() => void) | undefined;
  private abort = new AbortController();
  private closed = false;

  constructor(private readonly d: ConnectorDeps) {}

  start(): void {
    this.d.onState(this.state, this.version);
    this.attempt();
  }

  // 待たずにつなぎ直す(窓が前面に来たとき)。つながっていれば、黙ったままになっていないかを確かめる。
  retryNow(): void {
    if (this.wire !== undefined) {
      this.wire.check();
      return;
    }
    if (this.stopRetry === undefined) return;
    this.stopRetry();
    this.attempt();
  }

  // 相手に要求を送り、相手が返した Result をそのまま返す。
  // つながっていなければ送らずに UnavailableError、送ったあとに結果が分からなくなれば UnknownOutcomeError を投げる。
  async call(method: string, params: unknown): Promise<unknown> {
    const access = remote.accessOf(method) ?? (this.d.restricted ? undefined : "once");
    if (access === undefined) throw forbidden();
    const { wire } = this;
    if (wire === undefined) throw new UnavailableError();
    const id = this.d.newID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        id,
        method,
        params,
        access,
        sentAt: this.d.clock.now().getTime(),
        boot: this.boot,
        resolve,
        reject,
        stopExpiry: () => {},
      });
      if (wire.send({ t: "req", id, method, params })) return;
      this.pending.delete(id);
      reject(new ValidationError("一度に送れるのは 64 MB までです"));
    });
  }

  // つなぐのをやめる(相手を外したとき、アプリを終えるとき)。返事を待っていた要求は、すべて投げて終わらせる。
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopRetry?.();
    this.wire = undefined;
    this.abort.abort();
    this.giveUp();
  }

  private attempt(): void {
    this.stopRetry = undefined;
    this.abort = new AbortController();
    void this.connect(this.abort).then((failure) => {
      if (failure === undefined || this.closed) return;
      this.abort.abort();
      const { event, reason } = failure;
      if (event !== "failed") this.giveUp();
      // 相手の答えは、相手の PC で何かを変えるまで変わらないので、間隔を空けて試す
      this.retryAfter(event === "failed" ? remote.retryDelayMs(this.failures++) : remote.retryDelayMs(Infinity));
      this.move(event, reason);
    });
  }

  // つながれば undefined、つなげなければその理由を返す。投げない。
  private async connect(abort: AbortController): Promise<{ event: remote.LinkEvent; reason: string } | undefined> {
    const { clock, greeting, dialer, authenticate, dialLimitMs = defaultDialLimitMs } = this.d;
    let stopLimit = clock.after(dialLimitMs, () => abort.abort());
    try {
      const box = await dialBox(dialer, abort.signal);
      stopLimit();
      if (box === undefined) return { event: "failed", reason: "timeout" };
      stopLimit = clock.after(handshakeLimitMs, () => abort.abort());
      const got = await authenticate(box);
      if (!got.ok) {
        const answered = got.reason === "denied" || got.reason === "incompatible";
        return { event: answered ? got.reason : "failed", reason: got.reason };
      }
      const wire = new Wire(box, got.codec, clock);
      const peer = await wire.greet(greeting);
      if (peer === undefined || wire.closed) return { event: "failed", reason: "closed" };
      this.version = peer.version;
      if (peer.version !== greeting.version) return { event: "incompatible", reason: "version" };
      this.online(wire, peer.boot);
      return undefined;
    } catch (e) {
      return { event: "failed", reason: errorKind(e) };
    } finally {
      stopLimit();
    }
  }

  private online(wire: Wire, boot: string): void {
    this.wire = wire;
    this.boot = boot;
    this.failures = 0;
    wire.onClose(() => this.lost(wire));
    wire.listen((m) => this.receive(wire, m));
    this.resend(wire);
    // 送り直しの途中で切れていれば、もう connecting を知らせている
    if (this.wire === wire) this.move("online", "");
  }

  private lost(wire: Wire): void {
    if (this.wire !== wire) return;
    this.wire = undefined;
    const now = this.d.clock.now().getTime();
    for (const p of this.pending.values()) {
      if (p.access !== "once") continue;
      // つながらないままでも、いつまでも待たせない
      p.stopExpiry = this.d.clock.after(Math.max(0, p.sentAt + resendLimitMs - now), () =>
        this.fail(p, new UnknownOutcomeError()),
      );
    }
    this.retryAfter(remote.retryDelayMs(this.failures++));
    this.move("lost", "closed");
  }

  // 返事を待っていた要求を、送った順に送り直す。
  // 状態を変える要求は、相手が起動し直したか 10 分を過ぎていれば、実行されたかを相手も答えられないので送り直さない。
  private resend(wire: Wire): void {
    const now = this.d.clock.now().getTime();
    for (const p of this.pending.values()) {
      p.stopExpiry();
      if (p.access === "once" && (p.boot !== this.boot || now - p.sentAt >= resendLimitMs)) {
        this.fail(p, new UnknownOutcomeError());
      } else {
        wire.send({ t: "req", id: p.id, method: p.method, params: p.params });
      }
    }
  }

  private receive(wire: Wire, m: Message): void {
    switch (m.t) {
      case "res": {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        p?.resolve(m.result);
        return;
      }
      case "lost": {
        const p = this.pending.get(m.id);
        if (p !== undefined) this.fail(p, lostError(m.reason, p.access));
        return;
      }
      case "push":
        if (!this.d.restricted || remote.isPushAllowed(m.name)) this.d.onPush(m.name, m.payload);
        return;
      case "req":
      case "ready":
      case "ping":
        // 許可は一方向なので、相手からの要求は受けない
        wire.close();
        return;
      default:
        m satisfies never;
    }
  }

  private fail(p: Pending, e: Error): void {
    p.stopExpiry();
    this.pending.delete(p.id);
    p.reject(e);
  }

  private giveUp(): void {
    for (const p of this.pending.values()) {
      this.fail(p, p.access === "once" ? new UnknownOutcomeError() : new UnavailableError());
    }
  }

  private retryAfter(ms: number): void {
    this.stopRetry = this.d.clock.after(ms, () => this.attempt());
  }

  private move(event: remote.LinkEvent, reason: string): void {
    const next = remote.nextState(this.state, event);
    if (next === this.state && this.version === this.toldVersion) return;
    this.state = next;
    this.toldVersion = this.version;
    if (next === "online") console.info("PC につながりました", { machine: this.d.label });
    else console.warn("PC につながっていません", { machine: this.d.label, state: next, reason });
    this.d.onState(next, this.version);
  }
}

function forbidden(): Error {
  return new ConflictError("この操作は、相手の PC の画面で行ってください");
}

function lostError(reason: LostReason, access: remote.Access): Error {
  switch (reason) {
    case "forbidden":
      return forbidden();
    case "too_large":
      // 状態を変える操作は、もう実行されている
      return access === "once" ? new UnknownOutcomeError() : new ConflictError("データが大きすぎて受け取れません");
    case "expired":
    case "failed":
      return new UnknownOutcomeError();
    default:
      reason satisfies never;
      return new UnknownOutcomeError();
  }
}
