// 接続のたびの相互認証と、ペアリング。
//
// 使う部品: Ed25519(身元)、X25519(使い捨て)、HKDF-SHA256、HMAC-SHA256、scrypt。組み立ては、両方の身元を
// 署名に含める署名つき Diffie-Hellman(ISO/IEC 9798-3 と同じ型)。C はつなぐ側、S は受ける側。
//
//   記録 T = [用途, C の公開鍵, C の使い捨ての鍵, C の乱数, S の公開鍵, S の使い捨ての鍵, S の乱数]
//   文(役割, 中身...) = JSON([protocol, 役割, T, 中身...])。役割と用途が入るので、ほかの場面の署名を使い回せない
//
// 接続(用途 "connect")
//   1. C → S  hello  { v, purpose, key, eph, nonce }
//   2. S → C  hello  { v, key, eph, nonce }
//      C は key が記録した相手のものかを確かめ、違えば署名を出さずに切る。
//   3. C → S  auth   { sig = 署名_C(文("client")) }
//      S は 署名 → 許した相手か → 利用者名が記録と同じか、の順に確かめる。署名が違えば何も返さずに切る。
//   4. S → C  result { ok, sig = 署名_S(文("server-accept" か "server-reject")) }
//      C は署名を確かめる。拒否を信じるのも、署名が正しいときだけ。
//   5. 両側で 秘密 = X25519(自分の使い捨ての秘密鍵, 相手の使い捨ての公開鍵) を求め、向きごとの鍵を作る。
//        鍵_C→S = HKDF(秘密, salt = SHA-256(JSON(T)), info = protocol + " client-to-server")
//        鍵_S→C = HKDF(秘密, salt = SHA-256(JSON(T)), info = protocol + " server-to-client")
//      この先は全部この鍵で暗号化する(通し番号の扱いは wire.ts)。
//
// ペアリング(用途 "pair")。hello は同じ。C はまだ S の鍵を知らない。
//   3. C → S  pair   { name, sig = 署名_C(文("pair-client", name)), mac = HMAC(K, 文("pair-client", name)) }
//   4. S → C  paired { name, sig = 署名_S(文("pair-server", name)), mac = HMAC(K, 文("pair-server", name)) }
//      断るときは rejected だけを返し、理由は教えない。
//        K = scrypt(コード, salt = SHA-256(JSON(T)))
//      コードそのものは送らない。間に入って鍵を差し替えると両側の T が違うので、HMAC が合わない。
//      S は、C の HMAC が合うまで自分の HMAC を見せない。
import * as remote from "../../domain/remote/remote";
import type { Crypto, Identity } from "./crypto";
import { parseObject } from "./json";
import type { Mailbox } from "./mailbox";
import type { Codec } from "./wire";

const protocol = "tsumugi-remote-v1";
// 握手の版。形を変えたら上げる。違えばアプリの版も違うので、つながない。
const handshakeVersion = 1;

type Purpose = "connect" | "pair";
type Role = "client" | "server-accept" | "server-reject" | "pair-client" | "pair-server";

export type Self = { readonly crypto: Crypto; readonly identity: Identity };

// 失敗の種類。closed は途中で切れた(時間切れも)、malformed は形が違う、signature は署名が違う、
// wrong_key は相手の鍵が記録と違う、incompatible は握手の版が違う、denied は断られた。
export type Failure = "closed" | "malformed" | "signature" | "wrong_key" | "incompatible" | "denied";
type Failed = { readonly ok: false; readonly reason: Failure };
const failed = (reason: Failure): Failed => ({ ok: false, reason });

type Transcript = readonly [
  Purpose,
  remote.PublicKey,
  remote.PublicKey,
  string,
  remote.PublicKey,
  remote.PublicKey,
  string,
];
type Hello = { readonly key: remote.PublicKey; readonly eph: remote.PublicKey; readonly nonce: string };
type Ephemeral = ReturnType<Crypto["ephemeral"]>;

const statement = (role: Role, t: Transcript, ...content: string[]): string =>
  JSON.stringify([protocol, role, t, ...content]);

const saltOf = (crypto: Crypto, t: Transcript): string => crypto.hash(JSON.stringify(t));

function parseHello(m: Record<string, unknown>): Hello | undefined {
  const { key, eph, nonce } = m;
  if (typeof key !== "string" || typeof eph !== "string" || typeof nonce !== "string") return undefined;
  try {
    // 乱数も 32 バイトの base64url なので、同じ形で確かめる
    return { key: remote.newPublicKey(key), eph: remote.newPublicKey(eph), nonce: remote.newPublicKey(nonce) };
  } catch {
    return undefined;
  }
}

function newHello(self: Self): { eph: Ephemeral; hello: Hello } {
  const eph = self.crypto.ephemeral();
  return { eph, hello: { key: self.identity.publicKey, eph: eph.publicKey, nonce: self.crypto.nonce() } };
}

// 手順 5。向きごとに鍵を分けるので、送ったものを相手から来たものとして送り返されても開かない。
function newCodec(self: Self, eph: Ephemeral, peer: remote.PublicKey, t: Transcript, side: "client" | "server") {
  const secret = eph.agree(peer);
  if (secret === undefined) return undefined;
  const { crypto } = self;
  const salt = saltOf(crypto, t);
  const up = crypto.derive(secret, salt, `${protocol} client-to-server`);
  const down = crypto.derive(secret, salt, `${protocol} server-to-client`);
  const [out, into] = side === "client" ? [up, down] : [down, up];
  return {
    seal: (counter, plain) => crypto.seal(out, counter, plain),
    open: (counter, sealed) => crypto.open(into, counter, sealed),
  } satisfies Codec;
}

// ---- つなぐ側 ----

type Greeted = { readonly ok: true; readonly eph: Ephemeral; readonly server: Hello; readonly t: Transcript };

async function greetServer(box: Mailbox, self: Self, purpose: Purpose): Promise<Greeted | Failed> {
  const { eph, hello } = newHello(self);
  box.send(JSON.stringify({ t: "hello", v: handshakeVersion, purpose, ...hello }));
  const text = await box.next();
  if (text === undefined) return failed("closed");
  const m = parseObject(text);
  if (m?.["t"] !== "hello") return failed("malformed");
  if (m["v"] !== handshakeVersion) return failed("incompatible");
  const server = parseHello(m);
  if (server === undefined) return failed("malformed");
  const t: Transcript = [purpose, hello.key, hello.eph, hello.nonce, server.key, server.eph, server.nonce];
  return { ok: true, eph, server, t };
}

// connect は記録した相手(key)と確かめ合い、この先の暗号化を返す。箱は閉じない。
export async function connect(
  box: Mailbox,
  self: Self,
  key: remote.PublicKey,
): Promise<{ readonly ok: true; readonly codec: Codec } | Failed> {
  const g = await greetServer(box, self, "connect");
  if (!g.ok) return g;
  if (g.server.key !== key) return failed("wrong_key");
  box.send(JSON.stringify({ t: "auth", sig: self.identity.sign(statement("client", g.t)) }));

  const text = await box.next();
  if (text === undefined) return failed("closed");
  const m = parseObject(text);
  const sig = m?.["sig"];
  const accepted = m?.["ok"];
  if (m?.["t"] !== "result" || typeof sig !== "string" || typeof accepted !== "boolean") return failed("malformed");
  if (!self.crypto.verify(key, statement(accepted ? "server-accept" : "server-reject", g.t), sig)) {
    return failed("signature");
  }
  if (!accepted) return failed("denied");
  const codec = newCodec(self, g.eph, g.server.eph, g.t, "client");
  return codec === undefined ? failed("malformed") : { ok: true, codec };
}

// pair はコードで確かめ合い、相手の名前と公開鍵を返す。箱は閉じない。
export async function pair(
  box: Mailbox,
  self: Self,
  name: remote.DeviceName,
  code: remote.Code,
): Promise<{ readonly ok: true; readonly name: remote.DeviceName; readonly key: remote.PublicKey } | Failed> {
  const g = await greetServer(box, self, "pair");
  if (!g.ok) return g;
  const secret = await self.crypto.stretch(code.toString(), saltOf(self.crypto, g.t));
  const mine = statement("pair-client", g.t, name);
  box.send(JSON.stringify({ t: "pair", name, sig: self.identity.sign(mine), mac: self.crypto.mac(secret, mine) }));

  const text = await box.next();
  if (text === undefined) return failed("closed");
  const m = parseObject(text);
  if (m?.["t"] === "rejected") return failed("denied");
  const reply = m?.["t"] === "paired" ? parseProof(m) : undefined;
  if (reply === undefined) return failed("malformed");
  const theirs = statement("pair-server", g.t, reply.name);
  if (!self.crypto.verify(g.server.key, theirs, reply.sig)) return failed("signature");
  // HMAC が違うのは、コードを知らない相手だということ
  if (!self.crypto.checkMac(secret, theirs, reply.mac)) return failed("denied");
  return { ok: true, name: reply.name, key: g.server.key };
}

type Proof = { readonly name: remote.DeviceName; readonly sig: string; readonly mac: string };

function parseProof(m: Record<string, unknown>): Proof | undefined {
  const { name, sig, mac } = m;
  if (typeof name !== "string" || typeof sig !== "string" || typeof mac !== "string") return undefined;
  try {
    const parsed = remote.newDeviceName(name);
    // 署名の文に入る名前と、記録する名前を同じにする
    return parsed === name ? { name: parsed, sig, mac } : undefined;
  } catch {
    return undefined;
  }
}

// ---- 受ける側 ----

// Visitor は hello を交わした相手。key は名乗っただけで、まだ確かめていない。
export type Visitor = {
  readonly ok: true;
  readonly purpose: Purpose;
  readonly key: remote.PublicKey;
  readonly t: Transcript;
  readonly eph: Ephemeral;
  readonly clientEph: remote.PublicKey;
};

export async function greetClient(box: Mailbox, self: Self): Promise<Visitor | Failed> {
  const text = await box.next();
  if (text === undefined) return failed("closed");
  const m = parseObject(text);
  if (m?.["t"] !== "hello") return failed("malformed");
  const { eph, hello } = newHello(self);
  const reply = JSON.stringify({ t: "hello", v: handshakeVersion, ...hello });
  if (m["v"] !== handshakeVersion) {
    // 版が違うことを相手の画面に出せるよう、こちらの hello だけは返す
    box.send(reply);
    return failed("incompatible");
  }
  const purpose = m["purpose"];
  const client = parseHello(m);
  if ((purpose !== "connect" && purpose !== "pair") || client === undefined) return failed("malformed");
  box.send(reply);
  const t: Transcript = [purpose, client.key, client.eph, client.nonce, hello.key, hello.eph, hello.nonce];
  return { ok: true, purpose, key: client.key, t, eph, clientEph: client.eph };
}

// verifyClient は手順 3 の署名を確かめる。通れば、相手は v.key の持ち主。
export async function verifyClient(box: Mailbox, self: Self, v: Visitor): Promise<{ readonly ok: true } | Failed> {
  const text = await box.next();
  if (text === undefined) return failed("closed");
  const m = parseObject(text);
  const sig = m?.["sig"];
  if (m?.["t"] !== "auth" || typeof sig !== "string") return failed("malformed");
  return self.crypto.verify(v.key, statement("client", v.t), sig) ? { ok: true } : failed("signature");
}

export function reject(box: Mailbox, self: Self, v: Visitor): void {
  box.send(JSON.stringify({ t: "result", ok: false, sig: self.identity.sign(statement("server-reject", v.t)) }));
}

// accept は許したことを伝え、この先の暗号化を返す。相手の使い捨ての鍵が使えなければ、何も伝えず undefined。
export function accept(box: Mailbox, self: Self, v: Visitor): Codec | undefined {
  const codec = newCodec(self, v.eph, v.clientEph, v.t, "server");
  if (codec === undefined) return undefined;
  box.send(JSON.stringify({ t: "result", ok: true, sig: self.identity.sign(statement("server-accept", v.t)) }));
  return codec;
}

// receiveProof はペアリングの手順 3 を読み、署名まで確かめる。コードは checkCode で確かめる。
export async function receiveProof(
  box: Mailbox,
  self: Self,
  v: Visitor,
): Promise<{ readonly ok: true; readonly proof: Proof } | Failed> {
  const text = await box.next();
  if (text === undefined) return failed("closed");
  const m = parseObject(text);
  const proof = m?.["t"] === "pair" ? parseProof(m) : undefined;
  if (proof === undefined) return failed("malformed");
  return self.crypto.verify(v.key, statement("pair-client", v.t, proof.name), proof.sig)
    ? { ok: true, proof }
    : failed("signature");
}

// checkCode は相手がコードを知っているかを確かめる。知っていれば、手順 4 の返事を送る関数を返す。
export async function checkCode(
  self: Self,
  v: Visitor,
  proof: Proof,
  code: remote.Code,
): Promise<((box: Mailbox, name: remote.DeviceName) => void) | undefined> {
  const secret = await self.crypto.stretch(code.toString(), saltOf(self.crypto, v.t));
  if (!self.crypto.checkMac(secret, statement("pair-client", v.t, proof.name), proof.mac)) return undefined;
  return (box, name) => {
    const mine = statement("pair-server", v.t, name);
    box.send(JSON.stringify({ t: "paired", name, sig: self.identity.sign(mine), mac: self.crypto.mac(secret, mine) }));
  };
}

export function rejectPairing(box: Mailbox): void {
  box.send(JSON.stringify({ t: "rejected" }));
}
