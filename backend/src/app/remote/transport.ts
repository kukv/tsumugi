// 別の PC の tsumugi とつなぐ通信の境界。手順(合言葉、番号、切るかどうか)は持たない。実装は infra/remotelink。
import type { Address, Fingerprint } from "../../domain/remote/remote";

// PEM。保存は Repository に任せる。
export type Identity = { readonly key: string; readonly cert: string };

export interface Conn {
  // 相手の証明書の指紋。取れなければ undefined。
  readonly peer: Fingerprint | undefined;
  // 呼ぶまで、届いたものを渡さない。
  // 受けたのと同じ同期の区間で、start するか close する(しないと closed が終わらないことがある)。onLine は投げない。
  start(onLine: (line: string) => void): void;
  // 照合が済んだ印。未確認の接続の枠と時間の上限から外す。
  trust(): void;
  // 1 通の上限を広げる。つながってから呼ぶ。onLine の中で呼べば、続けて届いた行から効く。
  widen(): void;
  send(line: string): void;
  // 送ったものを流してから切る。流れなければ諦めて切る。
  finish(): void;
  // すぐ切る。
  close(): void;
  readonly closed: Promise<void>;
}

export interface Transport {
  createIdentity(): Identity;
  fingerprint(i: Identity): Fingerprint;
  // close は、待ち受けと、まだ trust していない接続を閉じる。待ち受けられなければ ConflictError。
  listen(i: Identity, onConn: (c: Conn) => void): Promise<{ close(): void }>;
  // 届かなければ ConflictError。signal を取り消すと、つながりかけを捨てて signal.reason を投げる。
  dial(i: Identity, to: Address, signal: AbortSignal): Promise<Conn>;
  // この PC の IPv4 のアドレス。
  addresses(): { name: string; address: string }[];
}
