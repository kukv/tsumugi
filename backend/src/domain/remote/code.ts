// 接続コードと、相手の証明書の指紋。
// エラーの文と cause に、コードや合言葉の中身を入れない。
import { ValidationError } from "../errors";
import { isSpace } from "../strings";

// 証明書の SHA-256(小文字の 16 進 64 文字)。
export type Fingerprint = string & { readonly __brand: "remote.Fingerprint" };

export function newFingerprint(hex: string): Fingerprint {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new ValidationError("指紋の形が正しくありません");
  return hex as Fingerprint;
}

// secret は合言葉(16 バイトの base64url)。
export type Code = { readonly fingerprint: Fingerprint; readonly secret: string };

const fingerprintBytes = 32;
const secretBytes = 16;
// 形の番号。
const codeVersion = "1";

function toBase64URL(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

// s は base64url の文字だけ。
function fromBase64URL(s: string): Uint8Array {
  return Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}

// random は合言葉にする 16 バイトの乱数。
export function newCode(own: Fingerprint, random: Uint8Array): Code {
  if (random.length !== secretBytes) throw new ValidationError("接続コードの乱数は 16 バイトにしてください");
  return { fingerprint: own, secret: toBase64URL(random) };
}

// "tsumugi-1-" のあとに、指紋と合言葉を続けた 48 バイトを base64url で書く。
export function formatCode(c: Code): string {
  const own = Uint8Array.from({ length: fingerprintBytes }, (_, i) =>
    Number.parseInt(c.fingerprint.slice(i * 2, i * 2 + 2), 16),
  );
  return `tsumugi-${codeVersion}-${toBase64URL(new Uint8Array([...own, ...fromBase64URL(`${c.secret}==`)]))}`;
}

// 貼り付けたときに混ざる空白と改行は除く。
export function parseCode(text: string): Code {
  const s = [...text].filter((r) => !isSpace(r)).join("");
  const match = /^tsumugi-([0-9]+)-(.*)$/.exec(s);
  const version = match?.[1];
  const body = match?.[2] ?? "";
  if (version !== undefined && version !== codeVersion) {
    throw new ValidationError("この tsumugi では読めない形の接続コードです。この PC の tsumugi を更新してください");
  }
  if (version === undefined || !/^[A-Za-z0-9_-]{64}$/.test(body)) {
    throw new ValidationError("接続コードが正しくありません");
  }
  const bytes = fromBase64URL(body);
  const hex = Array.from(bytes.subarray(0, fingerprintBytes), (b) => b.toString(16).padStart(2, "0")).join("");
  return { fingerprint: newFingerprint(hex), secret: toBase64URL(bytes.subarray(fingerprintBytes)) };
}

// 出したコードが有効な長さ(ミリ秒)。
export const codeLifetimeMs = 600_000;

// 出したコード 1 つ。
export class Offer {
  readonly code: Code;
  private readonly expiresAt: Date;

  constructor(f: { readonly code: Code; readonly expiresAt: Date }) {
    this.code = f.code;
    this.expiresAt = f.expiresAt;
  }

  // かかる時間から合言葉を推し量れないように、長さが同じなら途中で返さず全部の文字を比べる。
  accepts(secret: string, now: Date): boolean {
    const own = this.code.secret;
    if (secret.length !== own.length) return false;
    let diff = 0;
    for (let i = 0; i < own.length; i++) diff |= own.charCodeAt(i) ^ secret.charCodeAt(i);
    return diff === 0 && now.getTime() < this.expiresAt.getTime();
  }
}
