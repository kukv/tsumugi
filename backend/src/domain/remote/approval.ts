// コードを出した側が許可するまでの決まり。待つ時間、確認番号、2 本の接続のうち残すほうを持つ。
import type { Fingerprint } from "./code";

// 出した側が許可を待つ長さ(ミリ秒)。
export const approvalMs = 90_000;

// 両方の画面に出して見比べる番号。指紋の先頭 20 桁を 4 桁ずつ区切る。
export function confirmationNumber(fingerprint: Fingerprint): string {
  return [0, 4, 8, 12, 16].map((i) => fingerprint.slice(i, i + 4)).join(" ");
}

// 今の接続がこれより長くつながっていれば、新しい接続は同時につないだものではない。
// つなぐのに最長 20 秒かかるので、余裕を見る。
const staleMs = 30_000;

// 同じ相手との接続が 2 本になったとき、新しいほうに替えるか。引数は、それぞれコードを出した側の指紋と、
// 今の接続がつながってからの長さ(ミリ秒)。
// 両側で同じ 1 本が残るように、指紋の小さい PC が出した接続を残し、同じ向きなら新しいほうを残す。
// 相手がつなぎに来るのは相手の側でつながっていないときだけなので、古い接続は、切れたのに
// 気づいていないだけとみなして、向きに関わらず替える。
export function replaces(oldHost: Fingerprint, newHost: Fingerprint, oldAgeMs: number): boolean {
  return oldAgeMs > staleMs || newHost <= oldHost;
}

// 許可を待つ要求 1 つ。
export class Request {
  readonly id: string;
  readonly name: string; // 入れた側の PC の名前
  readonly fingerprint: Fingerprint; // 入れた側の指紋
  private readonly expiresAt: number;

  constructor(f: {
    readonly id: string;
    readonly name: string;
    readonly fingerprint: Fingerprint;
    readonly receivedAt: Date;
  }) {
    this.id = f.id;
    this.name = f.name;
    this.fingerprint = f.fingerprint;
    this.expiresAt = f.receivedAt.getTime() + approvalMs;
  }

  get number(): string {
    return confirmationNumber(this.fingerprint);
  }

  // 期限ちょうどは、切れている。
  expired(now: Date): boolean {
    return now.getTime() >= this.expiresAt;
  }
}
