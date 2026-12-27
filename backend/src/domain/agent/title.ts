// エージェントの表示名。
import { ValidationError } from "../errors";
import { trimSpace } from "../strings";

// 表示名の長さの上限(文字数)。
const titleMaxLen = 100;

// 制御文字(C0 と DEL と C1)。
const control = /[\x00-\x1f\x7f-\x9f]/u;

let create: (value: string) => Title;

// 画面に出す、作業の内容を表す名前。宛先と worktree の名前(Name)とは別で、同じタスクの中で重なってよい。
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

// 前後の空白を落として表示名にする。
export function newTitle(raw: string): Title {
  const v = trimSpace(raw);
  if (v === "") {
    throw new ValidationError("エージェントの表示名が空です");
  }
  if (control.test(v)) {
    throw new ValidationError("エージェントの表示名に改行などの制御文字は使えません");
  }
  // コードポイントで数える(s.length だと絵文字が 2 になる)
  if ([...v].length > titleMaxLen) {
    throw new ValidationError(`エージェントの表示名は ${titleMaxLen} 文字までです`);
  }
  return create(v);
}
