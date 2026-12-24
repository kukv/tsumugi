// 絶対パスの値オブジェクト(Go の internal/domain/fspath に当たる)。
import path from "node:path";
import { quote, ValidationError } from "../errors";
import type { Maybe } from "../maybe";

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
  private readonly value: string;

  // 外からは newAbs と zeroAbs でだけ作る
  private constructor(value: string) {
    this.value = value;
  }

  static {
    create = (value) => new Abs(value);
  }

  toString(): string {
    return this.value;
  }

  // 要素を連ねた絶対パスを返す。
  join(...elem: string[]): Abs {
    return create(clean(path.join(this.value, ...elem)));
  }

  // 最後の要素を返す(Go の filepath.Base)。根は区切り文字、空の値は "."。
  base(): string {
    if (this.value === "") return ".";
    if (this.value === path.parse(this.value).root) return path.sep;
    return path.basename(this.value);
  }

  // 親ディレクトリを返す(Go の filepath.Dir)。空の値の親は空の値。
  dir(): Abs {
    return this.value === "" ? this : create(clean(path.dirname(this.value)));
  }

  // このディレクトリから target への相対パスを返す(Go の filepath.Rel)。同じなら "."。
  // ドライブや UNC のサーバーが違うなど node の relative が相対で表せないときと、どちらかが空の値のときは ok が false。
  // Go と違い、Windows で同じサーバーの別の共有(\\srv\a から \\srv\b\c)は ok で "..\b\c" になる(Go はボリューム名が
  // 違うのでエラー)。いま使うのは repo の dirLabel だけで、".." で始まる結果を除くので、結果は Go と変わらない。
  rel(target: Abs): Maybe<string> {
    if (this.value === "" || target.value === "") return { ok: false };
    const r = path.relative(this.value, target.value);
    // node の relative は、相対で表せないと target の絶対パスを返す
    if (path.isAbsolute(r)) return { ok: false };
    return { ok: true, value: r === "" ? "." : r };
  }

  isZero(): boolean {
    return this.value === "";
  }

  equals(other: Abs): boolean {
    return this.value === other.value;
  }
}

// OS の区切り文字(Go の filepath.Separator)。
export const separator: string = path.sep;

const isWin32Sep = (c: string | undefined) => c === "\\" || c === "/";

// 絶対パスかを返す。Go の filepath.IsAbs と同じく、p(既定は動いている OS の node:path)で決まる。
// テストで Windows の判定を Mac でも確かめられるよう、p を引数で受ける。
// Windows では、node の isAbsolute は "\a" や "/c/Users" のようにボリュームの無いものも true にするが、
// Go はドライブ文字("C:\")か、区切り 2 つで始まる UNC("\\srv\share")の無いものを false にする。Go に合わせる。
// (Go がボリュームの中に ".." を含む UNC を false にするところや、\??\ の前置きの細かい扱いは写していない)
export function isAbs(raw: string, p: typeof path = path): boolean {
  if (p.sep !== "\\") return p.isAbsolute(raw);
  if (raw[1] === ":") return isWin32Sep(raw[2]);
  return isWin32Sep(raw[0]) && isWin32Sep(raw[1]);
}

export function newAbs(raw: string): Abs {
  if (!isAbs(raw)) {
    throw new ValidationError(`絶対パスを指定してください: ${quote(raw)}`);
  }
  return create(clean(raw));
}

// 「パス無し」の値(Go の fspath.Abs{})。
export const zeroAbs: Abs = create("");
