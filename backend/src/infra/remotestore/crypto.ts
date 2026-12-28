// app/remote/crypto.ts の部品を node:crypto で満たす。ここでは組み立てず、標準の部品を呼ぶだけにする。
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
  scrypt,
  sign,
  timingSafeEqual,
  verify,
} from "node:crypto";
import type { Crypto, Identity } from "../../app/remote/crypto";
import * as remote from "../../domain/remote/remote";

const cipher = "aes-256-gcm";
const tagBytes = 16;

// 1 回に 128 MB(128 × N × r)使う。maxmem はそれより少し大きくしないと断られる
const scryptOptions = { N: 2 ** 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };

type Curve = "Ed25519" | "X25519";

function toPublicKey(key: KeyObject): remote.PublicKey {
  return remote.newPublicKey(key.export({ format: "jwk" }).x ?? "");
}

function fromPublicKey(curve: Curve, x: remote.PublicKey): KeyObject {
  return createPublicKey({ key: { kty: "OKP", crv: curve, x }, format: "jwk" });
}

// GCM の使い捨ての値(12 バイト)。後ろの 8 バイトに番号を入れる。
function iv(counter: number): Buffer {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(BigInt(counter), 4);
  return b;
}

const hmac = (key: Uint8Array, text: string): Buffer => createHmac("sha256", key).update(text).digest();

export const nodeCrypto: Crypto = {
  nonce: () => randomBytes(32).toString("base64url"),

  ephemeral: () => {
    const { publicKey, privateKey } = generateKeyPairSync("x25519");
    return {
      publicKey: toPublicKey(publicKey),
      agree: (peer) => {
        try {
          return diffieHellman({ privateKey, publicKey: fromPublicKey("X25519", peer) });
        } catch {
          return undefined;
        }
      },
    };
  },

  verify: (key, text, signature) => {
    try {
      return verify(null, Buffer.from(text), fromPublicKey("Ed25519", key), Buffer.from(signature, "base64url"));
    } catch {
      return false;
    }
  },

  hash: (text) => createHash("sha256").update(text).digest("hex"),

  peerID: (key) =>
    remote.parsePeerID(createHash("sha256").update(Buffer.from(key, "base64url")).digest("hex").slice(0, 32)),

  derive: (secret, salt, info) => new Uint8Array(hkdfSync("sha256", secret, salt, info, 32)),

  stretch: (code, salt) =>
    new Promise((resolve, reject) => {
      // 成功のときのエラーは、Bun 1.5 では null、hutch が使う Bun 1.4 では undefined なので、両方を成功とみなす
      scrypt(code, salt, 32, scryptOptions, (e, key) => (e ? reject(e) : resolve(key)));
    }),

  mac: (key, text) => hmac(key, text).toString("base64url"),

  checkMac: (key, text, mac) => {
    const want = hmac(key, text);
    const got = Buffer.from(mac, "base64url");
    return got.length === want.length && timingSafeEqual(got, want);
  },

  seal: (key, counter, plain) => {
    const c = createCipheriv(cipher, key, iv(counter), { authTagLength: tagBytes });
    return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]).toString("base64");
  },

  open: (key, counter, sealed) => {
    const b = Buffer.from(sealed, "base64");
    if (b.length < tagBytes) return undefined;
    const d = createDecipheriv(cipher, key, iv(counter), { authTagLength: tagBytes });
    d.setAuthTag(b.subarray(b.length - tagBytes));
    try {
      return Buffer.concat([d.update(b.subarray(0, b.length - tagBytes)), d.final()]);
    } catch {
      return undefined;
    }
  },
};

// 保存する形(PKCS#8 の base64)の新しい秘密鍵。
export function newPrivateKey(): string {
  return generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
}

// 保存した秘密鍵から Identity を作る。Ed25519 の鍵でなければ投げる。エラーに鍵を含めない。
export function openIdentity(saved: string): Identity {
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: Buffer.from(saved, "base64"), type: "pkcs8", format: "der" });
  } catch {
    throw new Error("秘密鍵の形が正しくありません");
  }
  if (key.asymmetricKeyType !== "ed25519") throw new Error("秘密鍵の種類が正しくありません");
  return {
    publicKey: toPublicKey(createPublicKey(key)),
    sign: (text) => sign(null, Buffer.from(text), key).toString("base64url"),
  };
}
