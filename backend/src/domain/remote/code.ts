// ペアリングのコード。
import { ValidationError } from "../errors";

// 見間違えやすい 0・O・1・I・L を除いた英数字。31 文字なので、8 文字で約 40 ビット
const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const codeLength = 8;

export const codeLifetimeMs = 5 * 60_000;
const maxAttempts = 5;

export class Code {
  private constructor(private readonly value: string) {}

  // 人が入れたコードを読む。小文字、空白、ハイフンは直して受ける。
  static parse(raw: string): Code {
    const value = raw.replace(/[\s-]/g, "").toUpperCase();
    if (value.length !== codeLength || [...value].some((c) => !alphabet.includes(c))) {
      throw new ValidationError("コードは英数字 8 文字です");
    }
    return new Code(value);
  }

  static generate(): Code {
    // 256 は 31 で割り切れない。余りの分を捨てて、どの文字も同じ確率で出す
    const limit = 256 - (256 % alphabet.length);
    let value = "";
    while (value.length < codeLength) {
      const [b = limit] = globalThis.crypto.getRandomValues(new Uint8Array(1));
      if (b < limit) value += alphabet[b % alphabet.length];
    }
    return new Code(value);
  }

  toString(): string {
    return this.value;
  }
}

// Pairing は出したコード 1 つ分。1 回だけ使え、期限と、試せる回数がある。
// 並んで試されても数え漏らさないよう、これだけは状態を持つ。
export class Pairing {
  private attempts = 0;
  private closed = false;

  constructor(
    readonly code: Code,
    readonly expiresAt: Date,
  ) {}

  // 1 回試す。照らし合わせる計算の前に呼び、試せないなら計算もしない(計算のあとに数えると、並べた分だけ多く試せる)。
  tryOnce(now: Date): boolean {
    if (this.closed || now.getTime() >= this.expiresAt.getTime() || this.attempts >= maxAttempts) return false;
    this.attempts++;
    return true;
  }

  // 使い切る。正しいコードが並んで届いても、true を返すのは 1 回だけ。
  consume(): boolean {
    if (this.closed) return false;
    this.closed = true;
    return true;
  }

  // 新しいコードを出したときと、受け付けを止めたときに無効にする。
  cancel(): void {
    this.closed = true;
  }
}
