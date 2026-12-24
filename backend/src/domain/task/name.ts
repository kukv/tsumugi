// タスク名(Go の internal/domain/task/name.go に当たる)。
import { ValidationError } from "../errors";
import { isSpace } from "../isspace";

// タスク名の長さの上限(バイト数)。dirName がファイル名の長さの上限に収まるようにする。
const nameMaxBytes = 255;

// Go の unicode.IsControl(C0 と DEL と C1)。
const control = /[\x00-\x1f\x7f-\x9f]/u;
// Go の unicode.IsLetter と unicode.IsDigit。
const letterOrDigit = /[\p{L}\p{Nd}]/u;

function isLetterOrDigit(r: string): boolean {
  return letterOrDigit.test(r);
}

// Go の strings.TrimSpace(unicode.IsSpace の文字を前後から落とす)。
export function trimSpace(s: string): string {
  const rs = [...s];
  let start = 0;
  let end = rs.length;
  while (start < end && isSpace(rs[start] ?? "")) start++;
  while (end > start && isSpace(rs[end - 1] ?? "")) end--;
  return rs.slice(start, end).join("");
}

// UTF-8 にしたときのバイト数(Go の len(s))。
function utf8Length(s: string): number {
  let n = 0;
  for (const r of s) {
    const c = r.codePointAt(0) ?? 0;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

let create: (value: string) => Name;

// タスク名。ブランチ名とは別で、日本語や空白も使える。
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

  equals(other: Name): boolean {
    return this.value === other.value;
  }

  // タスクのディレクトリ名を返す。文字と数字(日本語も)、"-"、"_"、"." を残し、
  // それ以外の並びを "-" 1 つにして、両端の "-" と先頭の "." を落とす
  // (空白や記号を含むパスで動かない道具があり、"." で始まると隠しディレクトリになるため)。
  dirName(): string {
    const kept: string[] = [];
    let field = "";
    for (const r of this.value) {
      if (isLetterOrDigit(r) || /\p{M}/u.test(r) || "-_.".includes(r)) {
        field += r;
      } else if (field !== "") {
        kept.push(field);
        field = "";
      }
    }
    if (field !== "") kept.push(field);
    return kept
      .join("-")
      .replace(/^[-.]+/, "")
      .replace(/-+$/, "");
  }
}

function invalidNameReason(s: string): string {
  if (s === "") return "タスク名が空です";
  if (control.test(s)) return "タスク名に改行などの制御文字は使えません";
  if (s.startsWith(".")) return "タスク名は「.」で始められません";
  if (![...s].some(isLetterOrDigit)) return "タスク名に文字か数字を入れてください";
  if (utf8Length(s) > nameMaxBytes) return "タスク名が長すぎます（日本語でおよそ 80 文字まで）";
  return "";
}

// 前後の空白を落としてタスク名にする。
export function newName(raw: string): Name {
  const v = trimSpace(raw);
  const reason = invalidNameReason(v);
  if (reason !== "") {
    throw new ValidationError(reason);
  }
  return create(v);
}
