// つながる相手。
import { ValidationError } from "../errors";
import { trimSpace } from "../strings";

declare const publicKeyBrand: unique symbol;
declare const peerIDBrand: unique symbol;
declare const deviceNameBrand: unique symbol;

// PublicKey は 32 バイトの公開鍵(Ed25519 か X25519)を、詰め物なしの base64url にしたもの。
export type PublicKey = string & { readonly [publicKeyBrand]: true };
// PeerID は相手の ID。公開鍵から決まる(SHA-256 の先頭 128 ビットの 16 進)。
export type PeerID = string & { readonly [peerIDBrand]: true };
export type DeviceName = string & { readonly [deviceNameBrand]: true };

// 32 バイトの最後の文字は下の 2 ビットが必ず 0。書き方を 1 通りに限り、文字列の比較を鍵の比較にする
const key32 = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export function newPublicKey(raw: string): PublicKey {
  if (!key32.test(raw)) throw new ValidationError("公開鍵の形が正しくありません");
  return raw as PublicKey;
}

export function parsePeerID(raw: string): PeerID {
  if (!/^[0-9a-f]{32}$/.test(raw)) throw new ValidationError("PC の ID の形が正しくありません");
  return raw as PeerID;
}

const maxNameLength = 64;

export function newDeviceName(raw: string): DeviceName {
  const name = trimSpace(raw);
  // 相手が名乗った名前を画面とログに出すので、改行や向きを変える文字は受けない
  if (name === "" || [...name].length > maxNameLength || /[\p{C}\p{Zl}\p{Zp}]/u.test(name)) {
    throw new ValidationError("PC の名前は 1〜64 文字で、改行などの制御文字は使えません");
  }
  return name as DeviceName;
}

// Peer は、この PC の操作を許した相手。login は、ペアリングのときに tailscale serve が付けた利用者名。
export type Peer = {
  readonly id: PeerID;
  readonly name: DeviceName;
  readonly key: PublicKey;
  readonly login: string;
};

export function newPeer(p: { id: string; name: string; key: string; login: string }): Peer {
  if (p.login === "") throw new ValidationError("Tailscale の利用者名がありません");
  return { id: parsePeerID(p.id), name: newDeviceName(p.name), key: newPublicKey(p.key), login: p.login };
}

// Machine は、この PC からつなぐ相手。host は Tailscale の名前。
export type Machine = {
  readonly id: PeerID;
  readonly name: DeviceName;
  readonly key: PublicKey;
  readonly host: string;
};

export function newMachine(m: { id: string; name: string; key: string; host: string }): Machine {
  if (m.host === "") throw new ValidationError("つなぐ PC の名前がありません");
  return { id: parsePeerID(m.id), name: newDeviceName(m.name), key: newPublicKey(m.key), host: m.host };
}
