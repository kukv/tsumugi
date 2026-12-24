// git のブランチ名の値オブジェクト(Go の internal/domain/branch に当たる)。
import { quote, ValidationError } from "../errors";

function invalidReason(s: string): string {
  if (s === "") return "空です";
  if (s === "@") return "「@」だけです";
  if (s.startsWith("-")) return "「-」で始まっています";
  if (s.startsWith("/") || s.endsWith("/")) return "「/」で始まるか終わっています";
  if (s.includes("//")) return "「//」を含んでいます";
  if (s.includes("..")) return "「..」を含んでいます";
  if (s.includes("@{")) return "「@{」を含んでいます";
  if (s.endsWith(".")) return "「.」で終わっています";
  for (const part of s.split("/")) {
    if (part.startsWith(".")) return "「/」で区切った部分が「.」で始まっています";
    if (part.endsWith(".lock")) return "「/」で区切った部分が「.lock」で終わっています";
  }
  for (const r of s) {
    const cp = r.codePointAt(0) ?? 0;
    if (cp < 0x20 || cp === 0x7f || " ~^:?*[\\".includes(r)) {
      return "使えない文字（空白、~ ^ : ? * [ \\ や制御文字）を含んでいます";
    }
  }
  return "";
}

// Name のコンストラクタはクラスの外から呼べないので、モジュールの中の生成だけをここで受け取る
let create: (value: string) => Name;

// git check-ref-format --branch を通るブランチ名。空の値(zeroName)は「名前無し」。
export class Name {
  private readonly value: string;

  private constructor(value: string) {
    this.value = value;
  }

  static {
    create = (value) => new Name(value);
  }

  toString(): string {
    return this.value;
  }

  isZero(): boolean {
    return this.value === "";
  }

  equals(other: Name): boolean {
    return this.value === other.value;
  }

  // 同じリポの 2 体目以降のための "<n>-<i>" を返す。i は 2 以上。
  suffixed(i: number): Name {
    if (i < 2) {
      throw new ValidationError(`ブランチ名の番号 ${i} は 2 以上にしてください`);
    }
    return newName(`${this.value}-${i}`);
  }
}

// git check-ref-format --branch と同じ規則で検証する。
export function newName(raw: string): Name {
  const reason = invalidReason(raw);
  if (reason !== "") {
    throw new ValidationError(`ブランチ名 ${quote(raw)} は使えません（${reason}）`);
  }
  return create(raw);
}

// 「名前無し」の値(Go の branch.Name{})。
export const zeroName: Name = create("");
