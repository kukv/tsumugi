// 大きい返事の本文を、何通かに分けて送るための分け方とつなぎ方。
import { ConflictError } from "../errors";

// 1 通に入れる本文の長さ(UTF-16)。JSON の本文なら 1 通が 64 KiB に収まる(計測で最大 60,065 バイト)。
export const partLength = 20_000;
// 返事 1 件の本文の上限(UTF-16)。40 通までに収まり、続けて取り直しても届く通数の上限に届かない。
export const maxBodyLength = 800_000;

// text は JSON の文字列(制御文字が逃がしてあるので、送るときに大きさが膨らまない)。
// サロゲートの組の途中でも分けるが、つなげば元に戻る。空の文字列でも 1 つ返す。
export function split(text: string): string[] {
  const parts = [text.slice(0, partLength)];
  for (let i = partLength; i < text.length; i += partLength) parts.push(text.slice(i, i + partLength));
  return parts;
}

// 届いた本文をつなぐ。
export class Parts {
  private readonly bodies: string[] = [];
  private length = 0;

  // 合計か通数が上限を超えるなら ConflictError。空の本文は長さが増えないので、通数も数える。
  add(body: string): void {
    if (this.length + body.length > maxBodyLength || this.bodies.length >= maxBodyLength / partLength) {
      throw new ConflictError("相手の PC からの返事が大きすぎます");
    }
    this.length += body.length;
    this.bodies.push(body);
  }

  text(): string {
    return this.bodies.join("");
  }
}
