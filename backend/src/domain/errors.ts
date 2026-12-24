// 全パッケージで共有するドメインエラー(Go の internal/domain/errors.go に当たる)。
// message は Go の err.Error() と同じ文字列にする。Go の fmt.Errorf("%w: 詳細", domain.ErrXxx) は
// new XxxError("詳細") で、message は "種類: 詳細" になる。
import type { Maybe } from "./maybe";

// ドメインエラーの親。種類は子のクラスで表し、instanceof で見分ける(Go の errors.Is に当たる)。
export abstract class DomainError extends Error {
  protected constructor(kind: string, detail: string | undefined, options: ErrorOptions | undefined) {
    super(detail === undefined ? kind : `${kind}: ${detail}`, options);
    this.name = new.target.name;
  }
}

// 値の形式が不正なことを表す(Go の domain.ErrValidation)。
export class ValidationError extends DomainError {
  constructor(detail?: string, options?: ErrorOptions) {
    super("入力が正しくありません", detail, options);
  }
}

// 対象が無いことを表す(Go の domain.ErrNotFound)。
export class NotFoundError extends DomainError {
  constructor(detail?: string, options?: ErrorOptions) {
    super("見つかりません", detail, options);
  }
}

// 状態と矛盾する操作を表す(Go の domain.ErrConflict)。
export class ConflictError extends DomainError {
  constructor(detail?: string, options?: ErrorOptions) {
    super("いまの状態ではできません", detail, options);
  }
}

// findError は e か、その cause と AggregateError.errors を深さ優先でたどった先から、最初の cls のエラーを返す
// (Go の errors.As。Go は errors.Join の中も見る)。AggregateError は errors を cause より先に見る。
// Error でない値はたどらない。輪になっていても止まるよう、たどったものを覚える。
export function findError<T>(e: unknown, cls: new (...a: never[]) => T): Maybe<T> {
  const seen = new Set<unknown>();
  const walk = (cur: unknown): Maybe<T> => {
    if (!(cur instanceof Error) || seen.has(cur)) return { ok: false };
    if (cur instanceof cls) return { ok: true, value: cur };
    seen.add(cur);
    if (cur instanceof AggregateError) {
      for (const inner of cur.errors) {
        const found = walk(inner);
        if (found.ok) return found;
      }
    }
    return walk(cur.cause);
  };
  return walk(e);
}

// 表示できる文字(Go の strconv.IsPrint): 文字、記号、数字、句読点と ASCII の空白。
// U+3000 や U+00A0 のような ASCII 以外の空白や、書式の文字(U+200D など)は含まない。
const printable = /^[\p{L}\p{M}\p{N}\p{P}\p{S} ]$/u;

const shortEscapes: Record<string, string> = {
  "\x07": "\\a",
  "\b": "\\b",
  "\f": "\\f",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\v": "\\v",
};

const hex = (n: number, width: number) => n.toString(16).padStart(width, "0");

// Go の strconv.Quote(fmt の %q)と同じ規則で、引用符で囲んだ文字列を返す。
// 表示できる文字はそのまま、それ以外は \t や \x7f、\u3000、\U000e0001 に逃がす。
// JSON.stringify は "\x7f" を "\u007f" にするなど Go とずれるので使わない。
export function quote(s: string): string {
  let out = '"';
  for (const r of s) {
    const cp = r.codePointAt(0) ?? 0;
    if (r === '"' || r === "\\") {
      out += "\\" + r;
    } else if (printable.test(r)) {
      out += r;
    } else if (shortEscapes[r] !== undefined) {
      out += shortEscapes[r];
    } else if (cp < 0x20 || cp === 0x7f) {
      out += "\\x" + hex(cp, 2);
    } else if (cp < 0x10000) {
      // 対になっていないサロゲートもここに来る(Go の文字列には現れない)
      out += "\\u" + hex(cp, 4);
    } else {
      out += "\\U" + hex(cp, 8);
    }
  }
  return out + '"';
}
