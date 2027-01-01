// 1 本の接続の手順(pair、hello、許可、ping)。コードと相手の一覧は持たない(service.ts)。
// 届いた中身はログに出さない。
import { ConflictError, errorText } from "../../domain/errors";
import * as remote from "../../domain/remote/remote";
import type { Conn } from "./transport";

// pair の形の番号。
const pairVersion = 1;
// 相手の返事(paired、入れた側の hello)を待つ上限。
const replyMs = 10_000;
// 入れた側が、出した側の hello(許可)を待つ上限。出した側の上限が先に来るように、余裕を足す。
const hostHelloMs = remote.approvalMs + 10_000;
const pingMs = 15_000;
// これだけ何も届かなければ切る。
const silenceMs = 45_000;

export const refused = () =>
  new ConflictError("相手の PC に断られました。相手の PC で新しい接続コードを作成してください");

const notApproved = () =>
  new ConflictError(
    "相手の PC で許可されなかったか、通信が切れました。もう一度つなぐには、相手の PC で新しい接続コードを作成してください",
  );

const outdated = (who: "self" | "peer") => `${who === "self" ? "この PC" : "相手の PC"} の tsumugi を更新してください`;

const maybeRevoked = "相手の PC で取り消された可能性があります。つなぐ必要が無ければ、この PC でも取り消してください";

// host はコードを出した側、joiner は入れた側、rejoin は覚えた相手につなぎ直す入れた側。
export type Side =
  | {
      readonly kind: "host";
      readonly matches: (secret: string) => boolean;
      // 合言葉が合ったので、コードを使い切る
      readonly consume: () => void;
      // この PC がコードを出して許した相手として覚えているか。覚えていれば、コードも許可もなしでつなぐ
      readonly known: () => boolean;
    }
  | { readonly kind: "joiner"; readonly secret: string }
  // 相手の指紋が覚えたものと同じと確かめてから使う
  | { readonly kind: "rejoin" };

// つながったあとに、外へ渡す通信。
export type ExchangeMessage = Extract<remote.Message, { type: "request" | "response" | "refused" | "changed" }>;

export type LinkDeps = {
  readonly name: string; // この PC の名前
  readonly operations: readonly remote.Operation[]; // この PC が許し、頼む操作
  readonly after: (ms: number, fn: () => void) => () => void;
  // 入れた側で、合言葉が通って許可を待ち始めた
  readonly onPaired: () => void;
  // 出した側で、入れた側の hello を受けて許可を待ち始めた
  readonly onRequest: (name: string) => void;
  // つながった。operations は相手に頼めること
  readonly onHello: (name: string, operations: readonly remote.Operation[]) => void;
  // つながったあとに届いた。投げない
  readonly onMessage: (m: ExchangeMessage) => void;
  // つながった相手が、この PC を取り消した
  readonly onRevoked: () => void;
  // 接続が終わった。1 回だけ呼ぶ。problem は、相手の行に出す文があるとき
  readonly onEnd: (reason: ConflictError, problem: string | undefined) => void;
};

// 次に待っているもの。approval は許可(出した側だけ)、open はつながったあと。
type Phase = "pair" | "paired" | "hello" | "approval" | "open";

export class Link {
  private readonly conn: Conn;
  private readonly side: Side;
  private readonly d: LinkDeps;
  private phase: Phase;
  private over = false;
  // 出した側で、覚えた相手の hello から始まった
  private returning = false;
  // 許可を待つ間と、つながったあとは、ping を送り合う
  private alive = false;
  // 返事を待つ上限。alive のあとは、何も届かない時間の上限
  private cancelDeadline: () => void = () => {};
  // 許可を待つ全体の上限。何か届いても延びない
  private cancelLimit: () => void = () => {};
  private cancelPing: () => void = () => {};
  // 許可を待っている相手の名前と、頼めること
  private peerName = "";
  private peerOperations: readonly remote.Operation[] = [];

  constructor(conn: Conn, side: Side, d: LinkDeps) {
    this.conn = conn;
    this.side = side;
    this.d = d;
    this.phase = side.kind === "host" ? "pair" : side.kind === "joiner" ? "paired" : "hello";
  }

  get ended(): boolean {
    return this.over;
  }

  // 読み始め、入れた側は pair を、つなぎ直す側は hello を送る。Conn を受けたのと同じ同期の区間で呼ぶ。
  start(): void {
    this.conn.start((line) => this.receive(line));
    void this.conn.closed.then(() => {
      // 指紋を確かめた相手が hello を返さずに切るのは、覚えていないとき
      const refusedRejoin = this.side.kind === "rejoin" && this.phase === "hello";
      this.end(this.failure(), refusedRejoin ? maybeRevoked : undefined);
    });
    switch (this.side.kind) {
      case "host":
        return;
      case "joiner":
        this.send({ type: "pair", version: pairVersion, secret: this.side.secret });
        this.arm(replyMs);
        return;
      case "rejoin":
        this.sendHello(this.d.name);
        this.arm(replyMs);
        return;
      default:
        this.side satisfies never;
    }
  }

  // 出した側が許可した。許可を待っていなければ何もしない。
  approve(): void {
    if (this.over || this.phase !== "approval") return;
    this.sendHello(this.d.name);
    this.opened(this.peerName, this.peerOperations);
  }

  // つながっていれば送る。
  tell(m: remote.Message): void {
    if (!this.ended && this.phase === "open") this.send(m);
  }

  // 相手を取り消す。つながっていれば相手にも伝え、流してから切る。
  revoke(reason: ConflictError): void {
    if (this.phase !== "open") return this.close(reason);
    this.send({ type: "revoked" });
    this.end(reason);
    this.conn.finish();
  }

  // すぐ切る。タイマーもこの場で取り消す。
  close(reason: ConflictError = this.failure()): void {
    this.end(reason);
    this.conn.close();
  }

  private end(reason: ConflictError, problem?: string): void {
    if (this.over) return;
    this.over = true;
    this.cancelDeadline();
    this.cancelLimit();
    this.cancelPing();
    this.d.onEnd(reason, problem);
  }

  // 理由を指定せずに終わるときの文。
  private failure(): ConflictError {
    return this.side.kind === "joiner" && this.phase === "hello" ? notApproved() : refused();
  }

  private arm(ms: number): void {
    this.cancelDeadline();
    this.cancelDeadline = this.d.after(ms, () => this.close());
  }

  private limit(ms: number): void {
    this.cancelLimit = this.d.after(ms, () => this.close());
  }

  private keepAlive(): void {
    this.alive = true;
    this.arm(silenceMs);
    this.schedulePing();
  }

  private send(m: remote.Message): void {
    this.conn.send(JSON.stringify(m));
  }

  // Conn の onLine は投げてはいけないので、失敗はここで受けて切る。
  private receive(line: string): void {
    if (this.over) return;
    try {
      const m = remote.parseMessage(line);
      if (this.alive) this.arm(silenceMs);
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
        this.sendHello(this.d.name);
        this.phase = "hello";
        this.limit(hostHelloMs);
        this.keepAlive();
        this.d.onPaired();
        return;
      case "hello":
        if (m.type === "hello") this.handleHello(m);
        return;
      // 許可の前の頼みには答えない
      case "approval":
        return;
      case "open":
        if (m.type === "revoked") this.d.onRevoked();
        else if (m.type === "request" || m.type === "response" || m.type === "refused" || m.type === "changed") {
          this.d.onMessage(m);
        }
        return;
      default:
        this.phase satisfies never;
    }
  }

  // 合わなければ、理由を返さずに切る。
  private handlePair(m: remote.Message): void {
    const side = this.side;
    if (side.kind === "host" && m.type === "hello" && side.known()) {
      // コードが切れて待ち受けを閉じても、切れないようにする
      this.conn.trust();
      this.phase = "hello";
      this.returning = true;
      return this.handleHello(m);
    }
    if (side.kind !== "host" || m.type !== "pair" || m.version !== pairVersion || !side.matches(m.secret)) {
      return this.close();
    }
    // コードを使い切ると待ち受けが閉じ、trust していない接続は切れるので、先に trust する
    this.conn.trust();
    // ここからあとの失敗はログに残すので、先に段階を進める
    this.phase = "hello";
    side.consume();
    this.send({ type: "paired" });
    this.arm(replyMs);
  }

  // 出した側は、ここでは hello を返さずに許可を待つ。
  // 番号が合わなければ許可を待たず、名前を空にした hello を返してから切る(入れた側に理由を出すため)。
  private handleHello(m: Extract<remote.Message, { type: "hello" }>): void {
    const negotiated = remote.negotiate(remote.protocols, m.protocols);
    if (negotiated.kind === "update") {
      if (this.side.kind === "host") this.sendHello("");
      const text = outdated(negotiated.who);
      this.end(new ConflictError(text), text);
      this.conn.finish();
      return;
    }
    if (this.side.kind === "joiner") return this.opened(m.name, m.operations);
    if (this.side.kind === "rejoin" || this.returning) {
      if (this.returning) this.sendHello(this.d.name);
      this.keepAlive();
      return this.opened(m.name, m.operations);
    }
    this.peerName = m.name;
    this.peerOperations = m.operations;
    this.phase = "approval";
    this.limit(remote.approvalMs);
    this.keepAlive();
    this.d.onRequest(m.name);
  }

  private opened(name: string, operations: readonly remote.Operation[]): void {
    // 相手の大きい行が続けて届いていても読めるように、hello を扱う同じ区間で広げる
    this.conn.widen();
    this.cancelLimit();
    this.phase = "open";
    this.d.onHello(name, operations);
  }

  private sendHello(name: string): void {
    this.send({ type: "hello", protocols: remote.protocols, name, operations: this.d.operations });
  }

  private schedulePing(): void {
    this.cancelPing = this.d.after(pingMs, () => {
      this.send({ type: "ping" });
      this.schedulePing();
    });
  }
}
