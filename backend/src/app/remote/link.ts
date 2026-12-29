// 1 本の接続の手順(pair、hello、ping)。コードと相手の一覧は持たない(service.ts)。
// 届いた中身はログに出さない。
import { ConflictError, errorText } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { Conn } from "./transport";

// pair の形の番号。
const pairVersion = 1;
// 相手の返事(paired、hello)を待つ上限。
const replyMs = 10_000;
const pingMs = 15_000;
// これだけ何も届かなければ切る。
const silenceMs = 45_000;

const refused = () => new ConflictError("相手の PC に断られました。相手の PC で新しい接続コードを作成してください");

const outdated = (who: "self" | "peer") =>
  new ConflictError(`${who === "self" ? "この PC" : "相手の PC"} の tsumugi を更新してください`);

// host はコードを出した側、joiner は入れた側。
export type Side =
  | {
      readonly kind: "host";
      readonly matches: (secret: string) => boolean;
      // 合言葉が合ったので、コードを使い切る
      readonly consume: () => void;
    }
  | { readonly kind: "joiner"; readonly secret: string };

export type LinkDeps = {
  readonly name: string; // この PC の名前
  readonly after: (ms: number, fn: () => void) => () => void;
  // 相手の hello を受けた
  readonly onHello: (name: string) => void;
  // 接続が終わった。1 回だけ呼ぶ
  readonly onEnd: (reason: ConflictError) => void;
};

// 次に待っているもの。open は hello を受けたあと。
type Phase = "pair" | "paired" | "hello" | "open";

export class Link {
  private readonly conn: Conn;
  private readonly side: Side;
  private readonly d: LinkDeps;
  private phase: Phase;
  private ended = false;
  // 返事を待つ上限。open のあとは、何も届かない時間の上限
  private cancelDeadline: () => void = () => {};
  private cancelPing: () => void = () => {};

  constructor(conn: Conn, side: Side, d: LinkDeps) {
    this.conn = conn;
    this.side = side;
    this.d = d;
    this.phase = side.kind === "host" ? "pair" : "paired";
  }

  // 読み始め、入れた側は pair を送る。Conn を受けたのと同じ同期の区間で呼ぶ。
  start(): void {
    this.conn.start((line) => this.receive(line));
    void this.conn.closed.then(() => this.end(refused()));
    if (this.side.kind === "joiner") {
      this.send({ type: "pair", version: pairVersion, secret: this.side.secret });
      this.arm(replyMs);
    }
  }

  // すぐ切る。タイマーもこの場で取り消す。
  close(reason: ConflictError = refused()): void {
    this.end(reason);
    this.conn.close();
  }

  private end(reason: ConflictError): void {
    if (this.ended) return;
    this.ended = true;
    this.cancelDeadline();
    this.cancelPing();
    this.d.onEnd(reason);
  }

  private arm(ms: number): void {
    this.cancelDeadline();
    this.cancelDeadline = this.d.after(ms, () => this.close());
  }

  private send(m: remote.Message): void {
    this.conn.send(JSON.stringify(m));
  }

  // Conn の onLine は投げてはいけないので、失敗はここで受けて切る。
  private receive(line: string): void {
    if (this.ended) return;
    try {
      const m = remote.parseMessage(line);
      if (this.phase === "open") this.arm(silenceMs);
      if (m !== "unknown") this.handle(m);
    } catch (e) {
      // 照合の前の相手は誰でもつなげるので、ログを増やさせない
      if (this.phase === "pair") return this.close();
      console.warn("リモート接続で受け取った通信を扱えないので切ります", { err: errorText(e) });
      this.close();
    }
  }

  private handle(m: remote.Message): void {
    switch (this.phase) {
      case "pair":
        this.handlePair(m);
        return;
      case "paired":
        if (m.type !== "paired") return this.close();
        this.conn.trust();
        this.sendHello();
        this.phase = "hello";
        this.arm(replyMs);
        return;
      case "hello":
        if (m.type === "hello") this.handleHello(m);
        return;
      case "open":
        return;
      default:
        this.phase satisfies never;
    }
  }

  // 合わなければ、理由を返さずに切る。
  private handlePair(m: remote.Message): void {
    const side = this.side;
    if (side.kind !== "host" || m.type !== "pair" || m.version !== pairVersion || !side.matches(m.secret)) {
      return this.close();
    }
    // コードを使い切ると待ち受けが閉じ、trust していない接続は切れるので、先に trust する
    this.conn.trust();
    side.consume();
    this.send({ type: "paired" });
    this.phase = "hello";
    this.arm(replyMs);
  }

  // 出した側は、番号が合わなくても hello を返してから切る(入れた側に理由を出すため)。
  private handleHello(m: Extract<remote.Message, { type: "hello" }>): void {
    if (this.side.kind === "host") this.sendHello();
    const negotiated = remote.negotiate(remote.protocols, m.protocols);
    if (negotiated.kind === "update") {
      this.end(outdated(negotiated.who));
      this.conn.finish();
      return;
    }
    this.phase = "open";
    this.arm(silenceMs);
    this.schedulePing();
    this.d.onHello(m.name);
  }

  private sendHello(): void {
    this.send({ type: "hello", protocols: remote.protocols, name: this.d.name });
  }

  private schedulePing(): void {
    this.cancelPing = this.d.after(pingMs, () => {
      this.send({ type: "ping" });
      this.schedulePing();
    });
  }
}
