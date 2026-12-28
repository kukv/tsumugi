// 握手と暗号化に使う部品の境界。どれも標準の部品で、infra/remotestore が node:crypto で満たす。
// 組み立て方(何に署名し、何から鍵を作るか)は handshake.ts と wire.ts に書く。
import type * as remote from "../../domain/remote/remote";

export interface Crypto {
  // 一度だけ使う 32 バイトの乱数(base64url)。
  nonce(): string;
  // 使い捨ての X25519 の鍵を作る。agree は相手の公開鍵との共有の秘密で、使えない公開鍵(小さい位数の点など)なら undefined。
  ephemeral(): { readonly publicKey: remote.PublicKey; agree(peer: remote.PublicKey): Uint8Array | undefined };
  // Ed25519 の署名を確かめる。形が崩れていても投げず、false を返す。
  verify(key: remote.PublicKey, text: string, signature: string): boolean;
  // SHA-256(16 進)。
  hash(text: string): string;
  // 公開鍵から決まる相手の ID。
  peerID(key: remote.PublicKey): remote.PeerID;
  // HKDF-SHA256 で 32 バイトの鍵を作る。
  derive(secret: Uint8Array, salt: string, info: string): Uint8Array;
  // scrypt でコードから 32 バイトの鍵を作る。総当たりを遅くするため、わざと重い(1 回 128 MB)。
  stretch(code: string, salt: string): Promise<Uint8Array>;
  // HMAC-SHA256(base64url)。checkMac は時間の差を出さずに比べる。
  mac(key: Uint8Array, text: string): string;
  checkMac(key: Uint8Array, text: string, mac: string): boolean;
  // AES-256-GCM。counter を使い捨ての値にするので、同じ鍵と counter の組を二度使わない。
  // open は、鍵・counter・中身のどれかが違えば undefined。
  seal(key: Uint8Array, counter: number, plain: Uint8Array): string;
  open(key: Uint8Array, counter: number, sealed: string): Uint8Array | undefined;
}

// Identity はこの PC の Ed25519 の鍵。秘密鍵は infra から出さず、署名だけを渡す。
export interface Identity {
  readonly publicKey: remote.PublicKey;
  sign(text: string): string;
}
