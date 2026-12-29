// ほかの PC からの接続の受け付けの、オンとオフ。
//
// オンにする順: 待ち受け → 公開した印を保存(公開の直前) → tailnet へ公開 → オンを保存 → 受け付け始め。
// オフにする順: 受け付けをやめて切る → オフを保存 → 公開を消す → 印を外す → 待ち受けを閉じる。
// 公開を消せなければ、理由を出し、動いているあいだ間隔を空けて消し直す。
// どこで落ちても、印が残っていれば次の起動で片づくか、オンなら使い直す。
import { ConflictError, errorText } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import { Serial } from "../internal/serial";
import type { AccessRepository, AccessState, Clock } from "./deps";
import { errorKind } from "./kind";

export type AccessDeps = {
  // この版で受け付けを使えるか。false なら、保存がオンでも待ち受けも公開もしない
  readonly released: boolean;
  readonly repo: AccessRepository;
  readonly clock: Clock;
  // 手元の待ち受けを始める。使えなければ投げる
  readonly listen: () => Promise<{ close(): Promise<void> }>;
  // 待ち受けを tailnet に公開する。公開が自分のものになる前に mark を待つ。すでに公開していれば足さない
  readonly expose: (mark: () => Promise<void>, signal: AbortSignal) => Promise<void>;
  // 自分の足した公開だけを消し、もう無ければ true を返す。ほかの設定と混ざっていて消せなければ false
  readonly unexpose: () => Promise<boolean>;
  // 届いた接続を受けるか。オフにしたら、つながっている接続も切る(Host.setAccepting)
  readonly setAccepting: (on: boolean) => void;
  // 公開できない理由を、画面に出す文にする
  readonly explain: (e: unknown) => Promise<string>;
};

const notRemoved = "公開を消せていません。自動でもう一度試します";
const mixed = "同じポートに別の公開設定があるため、公開を消せていません。Tailscale の設定を確かめてください";

export class Access {
  // 待ち受け、公開、保存を変える仕事を 1 つずつ流す
  private readonly ops = new Serial();
  private listener: { close(): Promise<void> } | undefined;
  private abort = new AbortController();
  private stopRetry: (() => void) | undefined;
  private failures = 0;
  private problem = "";
  // 残っている公開を消せない理由。残っていなければ ""
  private leftover = "";
  private readonly warned = new Set<string>();
  private closed = false;

  // saved は repo から読んだもの。
  constructor(
    private readonly d: AccessDeps,
    private saved: AccessState,
  ) {}

  // on は受け付けるか、problem はオンなのに受けられていない理由か、オフなのに公開が残っている理由(無ければ "")。
  status(): { readonly on: boolean; readonly problem: string } {
    const on = this.d.released && this.saved.on;
    return { on, problem: on ? this.problem : this.leftover };
  }

  // 起動のときに、保存した設定のとおりにする。
  // 公開できなければオンのまま間隔を空けて試し直す(ログインの直後で Tailscale がまだ動いていないことがあるため)。
  start(): Promise<void> {
    return this.ops.run(() => this.resume());
  }

  // オンにできなければ、元に戻してから投げる。
  async setOn(on: boolean): Promise<void> {
    if (on) {
      if (!this.d.released) throw new ConflictError("この版では、まだ受け付けをオンにできません");
      return this.ops.run(() => this.turnOn());
    }
    // 順番を待つあいだも受けないよう、先に切る
    this.stop();
    return this.ops.run(() => this.turnOff());
  }

  // アプリを終えるとき。設定はオンのまま残し、公開は消す
  // (残すと、アプリが止まっているあいだに同じポートで待つ別のプロセスが tailnet に出てしまうため)。
  close(): Promise<void> {
    this.closed = true;
    this.stop();
    return this.ops.run(() => this.takeDown());
  }

  private async turnOn(): Promise<void> {
    if (this.closed || this.saved.on) return;
    this.stopRetry?.();
    this.stopRetry = undefined;
    try {
      await this.open();
      await this.save({ on: true });
    } catch (e) {
      await this.takeDown();
      this.retryRemoval();
      throw e;
    }
    // 待つあいだにオフか終わりを頼まれていれば、この次に片づく
    if (!this.abort.signal.aborted) this.d.setAccepting(true);
  }

  private async turnOff(): Promise<void> {
    // 先に並んでいた turnOn が始めた分も止める
    this.stop();
    if (this.saved.on) {
      try {
        await this.save({ on: false });
      } catch (e) {
        // オフにできなかったので、表示のとおりオンに戻す
        this.abort = new AbortController();
        await this.resume();
        throw e;
      }
    }
    this.problem = "";
    this.failures = 0;
    await this.takeDown();
    this.retryRemoval();
  }

  private stop(): void {
    this.abort.abort(new ConflictError("受け付けをやめました"));
    this.stopRetry?.();
    this.stopRetry = undefined;
    this.d.setAccepting(false);
  }

  private async resume(): Promise<void> {
    if (this.closed) return;
    this.stopRetry = undefined;
    if (!this.status().on) {
      await this.takeDown();
      this.retryRemoval();
      return;
    }
    try {
      if (this.listener === undefined) await this.open();
    } catch (e) {
      await this.takeDown();
      if (this.abort.signal.aborted) return;
      this.problem = await this.d.explain(e);
      this.warn("ほかの PC からの接続を受けられません", e);
      this.retryLater();
      return;
    }
    if (this.abort.signal.aborted) return;
    this.problem = "";
    this.warned.clear();
    this.failures = 0;
    this.d.setAccepting(true);
  }

  // オフなのに公開が残っていれば、あとで消し直す。
  private retryRemoval(): void {
    if (this.leftover !== "" && !this.closed && !this.status().on) this.retryLater();
  }

  private retryLater(): void {
    this.stopRetry = this.d.clock.after(remote.retryDelayMs(this.failures++), () => {
      void this.start().catch((e: unknown) => this.warn("受け付けを設定のとおりにできません", e));
    });
  }

  // 待ち受けて公開する。投げたら、呼ぶ側が takeDown で元に戻す。
  private async open(): Promise<void> {
    this.abort = new AbortController();
    const { signal } = this.abort;
    this.listener = await this.d.listen();
    await this.d.expose(async () => {
      signal.throwIfAborted();
      if (!this.saved.exposed) await this.save({ exposed: true });
    }, signal);
  }

  // 公開を消してから待ち受けを閉じる。公開を消せなくても投げず、印と理由(leftover)を残す。
  private async takeDown(): Promise<void> {
    if (this.saved.exposed) {
      try {
        if (await this.d.unexpose()) {
          await this.save({ exposed: false });
          this.leftover = "";
        } else {
          this.leftover = mixed;
        }
      } catch (e) {
        this.leftover = notRemoved;
        this.warn("tailnet への公開を消せません", e);
      }
    }
    const { listener } = this;
    this.listener = undefined;
    try {
      await listener?.close();
    } catch (e) {
      this.warn("待ち受けを閉じられません", e);
    }
  }

  private async save(change: Partial<AccessState>): Promise<void> {
    const next = { ...this.saved, ...change };
    await this.d.repo.save(next);
    this.saved = next;
  }

  // 試し直すたびに同じことを書かない。Tailscale の文には PC や利用者の名前が入りうるので、種類だけを残す。
  private warn(what: string, e: unknown): void {
    const text = `${what}: ${errorText(e)}`;
    if (this.warned.has(text)) return;
    this.warned.add(text);
    console.warn(what, { kind: errorKind(e) });
  }
}
