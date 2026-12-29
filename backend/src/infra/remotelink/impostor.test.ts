// テスト専用の最小の TLS 1.3 のクライアントとサーバー。テストは置かない。
// node:tls は鍵と合わない証明書を送れないので、証明書と署名の鍵を別々に選べるハンドシェイクを自前で組む。
// 組は X25519、暗号は TLS_AES_128_GCM_SHA256、署名は ecdsa_secp256r1_sha256 だけ。相手の証明書は確かめない。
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
const zero = Buffer.alloc(32);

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

// X25519 の鍵の組。agree は、相手の share との handshake secret を返す。
function keyShare() {
  const own = generateKeyPairSync("x25519");
  return {
    share: own.publicKey.export({ type: "spki", format: "der" }).subarray(-32),
    agree(theirs: Uint8Array) {
      const publicKey = createPublicKey({
        key: Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), theirs]),
        format: "der",
        type: "spki",
      });
      const shared = diffieHellman({ privateKey: own.privateKey, publicKey });
      return mac(expand(mac(zero, zero), "derived", hash(empty), 32), shared);
    },
  };
}

const mainSecret = (secret: Uint8Array) => mac(expand(secret, "derived", hash(empty), 32), zero);

const certificate = (cert: string) =>
  handshake(11, Buffer.concat([v8(empty), v24(Buffer.concat([v24(new X509Certificate(cert).raw), u16(0)]))]));

function certificateVerify(who: "client" | "server", transcript: Uint8Array, signingKey: string) {
  const context = Buffer.from(`TLS 1.3, ${who} CertificateVerify\0`);
  const signed = Buffer.concat([Buffer.alloc(64, 0x20), context, hash(transcript)]);
  return handshake(15, Buffer.concat([u16(0x403), v16(sign("sha256", signed, signingKey))]));
}

const finished = (secret: Uint8Array, transcript: Uint8Array) =>
  handshake(20, mac(expand(secret, "finished", empty, 32), hash(transcript)));

// type の中身を、keys で暗号にしたレコードで送る。
function seal(wire: Duplex, keys: ReturnType<typeof direction>, type: number, data: Uint8Array) {
  const plain = Buffer.concat([data, Buffer.from([type])]);
  const header = Buffer.concat([Buffer.from([23, 3, 3]), u16(plain.length + 16)]);
  const c = createCipheriv("aes-128-gcm", keys.key, keys.nonce());
  c.setAAD(header);
  wire.write(Buffer.concat([header, c.update(plain), c.final(), c.getAuthTag()]));
}

// 暗号のレコードを戻し、中身の種類と中身に分ける。
function unseal(keys: ReturnType<typeof direction>, header: Buffer, body: Buffer) {
  const d = createDecipheriv("aes-128-gcm", keys.key, keys.nonce());
  d.setAAD(header);
  d.setAuthTag(body.subarray(-16));
  const plain = Buffer.concat([d.update(body.subarray(0, -16)), d.final()]);
  let i = plain.length - 1;
  while (plain[i] === 0) i--;
  return { type: plain[i], data: plain.subarray(0, i) };
}

// wire に届くものを、レコードに分けて渡す。
function records(wire: Duplex, record: (header: Buffer, body: Buffer) => void) {
  let buffered: Buffer = empty;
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
}

// ClientHello や ServerHello の拡張の並びから、type の中身を取り出す。p は並びの長さの位置。
function extensionOf(message: Buffer, p: number, type: number): Buffer {
  const end = p + 2 + message.readUInt16BE(p);
  for (p += 2; p < end; p += 4 + message.readUInt16BE(p + 2)) {
    if (message.readUInt16BE(p) === type) return message.subarray(p + 4, p + 4 + message.readUInt16BE(p + 2));
  }
  return empty;
}

// wire(サーバーにつながる生のストリーム)の上で、cert を名乗り signingKey で署名する。
// ハンドシェイクを終えたら line を 1 行送る。
export function impersonate(wire: Duplex, cert: string, signingKey: string, line: string): void {
  const ephemeral = keyShare();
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
          extension(51, v16(Buffer.concat([u16(29), v16(ephemeral.share)]))),
        ]),
      ),
    ]),
  );
  let transcript = hello;
  let messages: Buffer = empty;
  let secret: Buffer = empty;
  let clientSecret: Buffer = empty;
  let read: ReturnType<typeof direction> | undefined;
  let write: ReturnType<typeof direction> | undefined;
  let done = false;

  const send = (message: Buffer) => {
    transcript = Buffer.concat([transcript, message]);
    if (write !== undefined) seal(wire, write, 22, message);
  };

  const serverHello = (body: Buffer) => {
    transcript = Buffer.concat([transcript, body]);
    // ヘッダ、版、乱数、session id、暗号、圧縮のあとが拡張。key_share は組の番号と長さのあとが鍵
    const p = 4 + 2 + 32;
    secret = ephemeral.agree(extensionOf(body, p + 1 + body.readUInt8(p) + 3, 51).subarray(4));
    clientSecret = expand(secret, "c hs traffic", hash(transcript), 32);
    read = direction(expand(secret, "s hs traffic", hash(transcript), 32));
    write = direction(clientSecret);
  };

  // サーバーの Finished を受けたら、Certificate、CertificateVerify、Finished を返す。
  const answer = () => {
    const appSecret = expand(mainSecret(secret), "c ap traffic", hash(transcript), 32);
    send(certificate(cert));
    send(certificateVerify("client", transcript, signingKey));
    send(finished(clientSecret, transcript));
    write = direction(appSecret);
    done = true;
    seal(wire, write, 23, Buffer.from(`${line}\n`));
  };

  records(wire, (header, body) => {
    if (header[0] === 22) return serverHello(body);
    if (header[0] !== 23 || read === undefined || done) return;
    const { type, data } = unseal(read, header, body);
    if (type !== 22) return;
    messages = Buffer.concat([messages, data]);
    while (messages.length >= 4 && messages.length >= 4 + messages.readUIntBE(1, 3)) {
      const message = messages.subarray(0, 4 + messages.readUIntBE(1, 3));
      messages = messages.subarray(message.length);
      transcript = Buffer.concat([transcript, message]);
      if (message[0] === 20) answer();
    }
  });
  wire.write(Buffer.concat([Buffer.from([22, 3, 1]), v16(hello)]));
}

// wire(クライアントにつながる生のストリーム)の上で、cert を名乗り signingKey で署名するサーバー。
// クライアントのアプリのデータは onData に渡す。
export function impersonateServer(
  wire: Duplex,
  cert: string,
  signingKey: string,
  onData: (data: Buffer) => void,
): void {
  let read: ReturnType<typeof direction> | undefined;
  // クライアントの Finished のあとに使う鍵
  let application: ReturnType<typeof direction> | undefined;

  records(wire, (header, body) => {
    if (header[0] === 22) {
      // ClientHello。版、乱数、session id、暗号の並び、圧縮のあとが拡張
      const id = body.subarray(39, 39 + body.readUInt8(38));
      let p = 39 + id.length;
      p += 2 + body.readUInt16BE(p);
      p += 1 + body.readUInt8(p);
      const shares = extensionOf(body, p, 51);
      // 並びの中の x25519(29)の鍵
      let q = 2;
      while (shares.readUInt16BE(q) !== 29) q += 4 + shares.readUInt16BE(q + 2);
      const ephemeral = keyShare();
      const secret = ephemeral.agree(shares.subarray(q + 4, q + 36));
      const extensions = Buffer.concat([
        extension(43, u16(0x304)),
        extension(51, Buffer.concat([u16(29), v16(ephemeral.share)])),
      ]);
      const hello = handshake(
        2,
        Buffer.concat([u16(0x303), randomBytes(32), v8(id), u16(0x1301), Buffer.from([0]), v16(extensions)]),
      );
      wire.write(Buffer.concat([Buffer.from([22, 3, 3]), v16(hello)]));

      let transcript = Buffer.concat([body, hello]);
      const serverSecret = expand(secret, "s hs traffic", hash(transcript), 32);
      read = direction(expand(secret, "c hs traffic", hash(transcript), 32));
      const write = direction(serverSecret);
      const send = (message: Buffer) => {
        transcript = Buffer.concat([transcript, message]);
        seal(wire, write, 22, message);
      };
      send(handshake(8, v16(empty)));
      send(certificate(cert));
      send(certificateVerify("server", transcript, signingKey));
      send(finished(serverSecret, transcript));
      application = direction(expand(mainSecret(secret), "c ap traffic", hash(transcript), 32));
    } else if (header[0] === 23 && read !== undefined) {
      const { type, data } = unseal(read, header, body);
      if (type === 23) onData(data);
      // 証明書を求めていないので、握手の中身は Finished だけ
      else if (type === 22) read = application;
    }
  });
}
