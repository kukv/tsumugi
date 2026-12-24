// 絶対パスの値オブジェクト(Go の internal/domain/fspath に当たる)。
import path from "node:path";
import { quote, ValidationError } from "../errors";

// Go の filepath.Clean に合わせて整える。node:path の normalize は末尾の区切りを残すので、
// 根(/、C:\、\\server\share\)でなければ落とす。区切りの重なりと . と .. は normalize が畳む。
function clean(p: string): string {
  const n = path.normalize(p);
  if (n.length > 1 && n.endsWith(path.sep) && n !== path.parse(n).root) {
    return n.slice(0, -1);
  }
  return n;
}

// Abs のコンストラクタはクラスの外から呼べないので、モジュールの中の生成だけをここで受け取る
let create: (value: string) => Abs;

// 整えた絶対パス。空の値(zeroAbs)は「パス無し」。
export class Abs {
  readonly #value: string;

  // 外からは newAbs と zeroAbs でだけ作る
  private constructor(value: string) {
    this.#value = value;
  }

  static {
    create = (value) => new Abs(value);
  }

  toString(): string {
    return this.#value;
  }

  // 要素を連ねた絶対パスを返す。
  join(...elem: string[]): Abs {
    return create(clean(path.join(this.#value, ...elem)));
  }

  isZero(): boolean {
    return this.#value === "";
  }

  equals(other: Abs): boolean {
    return this.#value === other.#value;
  }
}

// 絶対パスかは、Go の filepath.IsAbs と同じく動いている OS で決まる。
export function newAbs(raw: string): Abs {
  if (!path.isAbsolute(raw)) {
    throw new ValidationError(`絶対パスを指定してください: ${quote(raw)}`);
  }
  return create(clean(raw));
}

// 「パス無し」の値(Go の fspath.Abs{})。
export const zeroAbs: Abs = create("");
