// テスト専用の最小の TLS 1.3 クライアント。テストは置かない。
// node:tls は鍵と合わない証明書を送れないので、証明書と署名の鍵を別々に選べるハンドシェイクを自前で組む。
// 組は X25519、暗号は TLS_AES_128_GCM_SHA256、署名は ecdsa_secp256r1_sha256 だけ。サーバーは確かめない。
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
} from "node:crypto";
import type { Duplex } from "node:stream";

const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);
const u24 = (n: number) => Buffer.from([n >> 16, (n >> 8) & 255, n & 255]);
const v8 = (b: Uint8Array) => Buffer.concat([Buffer.from([b.length]), b]);
const v16 = (b: Uint8Array) => Buffer.concat([u16(b.length), b]);
const v24 = (b: Uint8Array) => Buffer.concat([u24(b.length), b]);
const hash = (b: Uint8Array) => createHash("sha256").update(b).digest();
const mac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
const expand = (secret: Uint8Array, label: string, context: Uint8Array, n: number) =>
  mac(secret, Buffer.concat([u16(n), v8(Buffer.from(`tls13 ${label}`)), v8(context), Buffer.from([1])])).subarray(0, n);
const handshake = (type: number, body: Uint8Array) => Buffer.concat([Buffer.from([type]), v24(body)]);
const extension = (type: number, body: Uint8Array) => Buffer.concat([u16(type), v16(body)]);
const empty = Buffer.alloc(0);

// 1 方向の鍵。レコードを 1 つ暗号にするか戻すたびに、番号を進める。
function direction(secret: Uint8Array) {
  const key = expand(secret, "key", empty, 16);
  const iv = expand(secret, "iv", empty, 12);
  let n = 0;
  return {
    key,
    nonce() {
      const x = Buffer.from(iv);
      x.writeUInt32BE((x.readUInt32BE(8) ^ n++) >>> 0, 8);
      return x;
    },
  };
}

// wire(サーバーにつながる生のストリーム)の上で、cert を名乗り signingKey で署名する。
// ハンドシェイクを終えたら line を 1 行送る。
export function impersonate(wire: Duplex, cert: string, signingKey: string, line: string): void {
  const ephemeral = generateKeyPairSync("x25519");
  const share = ephemeral.publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const hello = handshake(
    1,
    Buffer.concat([
      u16(0x303),
      randomBytes(32),
      v8(randomBytes(32)),
      v16(u16(0x1301)),
      v8(Buffer.from([0])),
      v16(
        Buffer.concat([
          extension(43, v8(u16(0x304))),
          extension(10, v16(u16(29))),
          extension(13, v16(u16(0x403))),
          extension(51, v16(Buffer.concat([u16(29), v16(share)]))),
        ]),
      ),
    ]),
  );
  let transcript = hello;
  let buffered: Buffer = empty;
  let messages: Buffer = empty;
  let secret: Buffer = empty;
  let clientSecret: Buffer = empty;
  let read: ReturnType<typeof direction> | undefined;
  let write: ReturnType<typeof direction> | undefined;
  let finished = false;

  const seal = (type: number, data: Uint8Array) => {
    if (write === undefined) return;
    const plain = Buffer.concat([data, Buffer.from([type])]);
    const header = Buffer.concat([Buffer.from([23, 3, 3]), u16(plain.length + 16)]);
    const c = createCipheriv("aes-128-gcm", write.key, write.nonce());
    c.setAAD(header);
    wire.write(Buffer.concat([header, c.update(plain), c.final(), c.getAuthTag()]));
  };
  const send = (message: Buffer) => {
    transcript = Buffer.concat([transcript, message]);
    seal(22, message);
  };

  const serverHello = (body: Buffer) => {
    transcript = Buffer.concat([transcript, body]);
    let p = 4 + 2 + 32;
    p += 1 + body.readUInt8(p);
    p += 3;
    const end = p + 2 + body.readUInt16BE(p);
    p += 2;
    let theirs: Buffer = empty;
    while (p < end) {
      const length = body.readUInt16BE(p + 2);
      if (body.readUInt16BE(p) === 51) theirs = body.subarray(p + 8, p + 4 + length);
      p += 4 + length;
    }
    const shared = diffieHellman({
      privateKey: ephemeral.privateKey,
      publicKey: createPublicKey({
        key: Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), theirs]),
        format: "der",
        type: "spki",
      }),
    });
    const zero = Buffer.alloc(32);
    secret = mac(expand(mac(zero, zero), "derived", hash(empty), 32), shared);
    clientSecret = expand(secret, "c hs traffic", hash(transcript), 32);
    read = direction(expand(secret, "s hs traffic", hash(transcript), 32));
    write = direction(clientSecret);
  };

  // サーバーの Finished を受けたら、Certificate、CertificateVerify、Finished を返す。
  const answer = () => {
    const main = mac(expand(secret, "derived", hash(empty), 32), Buffer.alloc(32));
    const appSecret = expand(main, "c ap traffic", hash(transcript), 32);
    const der = new X509Certificate(cert).raw;
    send(handshake(11, Buffer.concat([v8(empty), v24(Buffer.concat([v24(der), u16(0)]))])));
    const signed = Buffer.concat([
      Buffer.alloc(64, 0x20),
      Buffer.from("TLS 1.3, client CertificateVerify\0"),
      hash(transcript),
    ]);
    send(handshake(15, Buffer.concat([u16(0x403), v16(sign("sha256", signed, signingKey))])));
    send(handshake(20, mac(expand(clientSecret, "finished", empty, 32), hash(transcript))));
    write = direction(appSecret);
    finished = true;
    seal(23, Buffer.from(`${line}\n`));
  };

  const record = (header: Buffer, body: Buffer) => {
    const type = header[0];
    if (type === 22) return serverHello(body);
    if (type !== 23 || read === undefined || finished) return;
    const d = createDecipheriv("aes-128-gcm", read.key, read.nonce());
    d.setAAD(header);
    d.setAuthTag(body.subarray(-16));
    let plain = Buffer.concat([d.update(body.subarray(0, -16)), d.final()]);
    let i = plain.length - 1;
    while (plain[i] === 0) i--;
    if (plain[i] !== 22) return;
    plain = plain.subarray(0, i);
    messages = Buffer.concat([messages, plain]);
    while (messages.length >= 4 && messages.length >= 4 + messages.readUIntBE(1, 3)) {
      const message = messages.subarray(0, 4 + messages.readUIntBE(1, 3));
      messages = messages.subarray(message.length);
      transcript = Buffer.concat([transcript, message]);
      if (message[0] === 20) answer();
    }
  };

  wire.on("error", () => {});
  wire.on("data", (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 5 && buffered.length >= 5 + buffered.readUInt16BE(3)) {
      const length = 5 + buffered.readUInt16BE(3);
      const header = buffered.subarray(0, 5);
      const body = buffered.subarray(5, length);
      buffered = buffered.subarray(length);
      record(header, body);
    }
  });
  wire.write(Buffer.concat([Buffer.from([22, 3, 1]), v16(hello)]));
}
