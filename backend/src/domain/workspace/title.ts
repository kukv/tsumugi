// ワークスペースの表示名。
import { ValidationError } from "../errors";
import { trimSpace } from "../strings";

// 表示名の長さの上限(文字数)。
const titleMaxLen = 100;

// 制御文字(C0 と DEL と C1)。
const control = /[\x00-\x1f\x7f-\x9f]/u;

let create: (value: string) => Title;

// ワークスペースの表示名(作ったときの名前とは別)。ディレクトリ名にはしないので "/" や先頭の "." も使える。
// 空の値(zeroTitle)は「付けていない」。
export class Title {
  private readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static {
    create = (value) => new Title(value);
  }

  isZero(): boolean {
    return this.value === "";
  }

  toString(): string {
    return this.value;
  }

  equals(other: Title): boolean {
    return this.value === other.value;
  }
}

// 「付けていない」の値。
export const zeroTitle: Title = create("");

// 前後の空白を落として表示名にする。空白だけなら ValidationError。
export function newTitle(raw: string): Title {
  const v = trimSpace(raw);
  if (v === "") throw new ValidationError("ワークスペースの名前を入力してください");
  if (control.test(v)) {
    throw new ValidationError("ワークスペースの名前に改行などの制御文字は使えません");
  }
  // コードポイントで数える(s.length だと絵文字が 2 になる)
  if ([...v].length > titleMaxLen) {
    throw new ValidationError(`ワークスペースの名前は ${titleMaxLen} 文字までです`);
  }
  return create(v);
}
