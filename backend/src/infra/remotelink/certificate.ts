// 互いを指紋で確かめるための、自分で署名した証明書。node:crypto は証明書を作れないので、DER を自前で組む。
// P-256、ecdsa-with-SHA256、CN は tsumugi。照合は指紋で行うので、有効期間は切れない長さにする。
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import type { Identity } from "../../app/remote/transport";
import { newFingerprint, type Fingerprint } from "../../domain/remote/remote";

function length(n: number): Buffer {
  if (n < 128) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let rest = n; rest > 0; rest >>= 8) bytes.unshift(rest & 255);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

// DER の 1 要素(タグ、長さ、中身)。
function tlv(tag: number, ...content: Uint8Array[]): Buffer {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

const sequence = (...content: Uint8Array[]) => tlv(0x30, ...content);
// ecdsa-with-SHA256
const algorithm = sequence(Buffer.from("06082a8648ce3d040302", "hex"));
// CN=tsumugi
const name = sequence(tlv(0x31, sequence(Buffer.from("0603550403", "hex"), tlv(0x0c, Buffer.from("tsumugi")))));
// 2020-01-01 から 9999-12-31 まで
const validity = sequence(tlv(0x17, Buffer.from("200101000000Z")), tlv(0x18, Buffer.from("99991231235959Z")));
// v3
const version = tlv(0xa0, Buffer.from([2, 1, 2]));

export function createIdentity(): Identity {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  // 正の数で、先頭のバイトが 0 にならない番号
  const serial = randomBytes(16);
  serial[0] = (serial.readUInt8(0) & 0x7f) | 0x40;
  const tbs = sequence(
    version,
    tlv(0x02, serial),
    algorithm,
    name,
    validity,
    name,
    publicKey.export({ type: "spki", format: "der" }),
  );
  // BIT STRING の先頭の 0 は、余りのビットが無いことを表す
  const der = sequence(tbs, algorithm, tlv(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey)));
  const lines = der.toString("base64").replace(/.{64}(?=.)/g, "$&\n");
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`,
  };
}

export function fingerprintOf(der: Uint8Array): Fingerprint {
  return newFingerprint(createHash("sha256").update(der).digest("hex"));
}

export function fingerprint(i: Identity): Fingerprint {
  return fingerprintOf(new X509Certificate(i.cert).raw);
}
