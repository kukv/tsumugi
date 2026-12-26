// 保存した JSON を行の型(xxxRow)に読む補助。前の版から引き継いだ読み方に合わせる:
// 無い項目と null はゼロ値、型の違う項目は失敗、知らない項目は無視、項目の名前は大文字と小文字を区別しない(後に書いたものが勝つ)。
// (前の版の Go の encoding/json の振る舞いを写したもの。エラーの文もそれに合わせる)
import { quote } from "../../domain/errors";
import { equalFold } from "../../domain/strings";

export type JsonObject = Readonly<Record<string, unknown>>;

// json のエラーの文に出す、JSON の値の種類。
function jsonType(v: unknown): string {
  if (Array.isArray(v)) return "array";
  if (typeof v === "boolean") return "bool";
  return typeof v; // string / number / object
}

function mismatch(v: unknown, where: string, goType: string): Error {
  return new Error(`json: cannot unmarshal ${jsonType(v)} into Go value ${where} of type ${goType}`);
}

// JSON の文字列を読む。読めなければ投げる(文は JSON.parse のもの)。
export function parseJSON(text: string): unknown {
  return JSON.parse(text);
}

// オブジェクトとして読む。null は項目の無いオブジェクトとみなす。
export function object(v: unknown, where: string): JsonObject {
  if (v === null || v === undefined) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw mismatch(v, where, "struct");
  return v as JsonObject;
}

// name の項目の値を返す。大文字と小文字を区別せずに探し、いくつもあれば後のものを使う。
export function field(o: JsonObject, name: string): unknown {
  let found: unknown;
  for (const key of Object.keys(o)) {
    if (key === name || equalFold(key, name)) found = o[key];
  }
  return found;
}

export function str(o: JsonObject, name: string, where: string): string {
  const v = field(o, name);
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw mismatch(v, `${where}.${name}`, "string");
  return v;
}

export function bool(o: JsonObject, name: string, where: string): boolean {
  return boolOr(o, name, false, where);
}

// 無い項目と null を dflt で読む真偽値。
export function boolOr(o: JsonObject, name: string, dflt: boolean, where: string): boolean {
  const v = field(o, name);
  if (v === undefined || v === null) return dflt;
  if (typeof v !== "boolean") throw mismatch(v, `${where}.${name}`, "bool");
  return v;
}

export function int(o: JsonObject, name: string, where: string): number {
  const v = field(o, name);
  if (v === undefined || v === null) return 0;
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw mismatch(v, `${where}.${name}`, "int");
  return v;
}

export function float(o: JsonObject, name: string, where: string): number {
  const v = field(o, name);
  if (v === undefined || v === null) return 0;
  if (typeof v !== "number") throw mismatch(v, `${where}.${name}`, "float64");
  return v;
}

// 配列として読み、要素を each で読む。無い項目と null は空。
export function list<T>(o: JsonObject, name: string, where: string, each: (v: unknown) => T): T[] {
  return array(field(o, name), `${where}.${name}`, each);
}

export function array<T>(v: unknown, where: string, each: (v: unknown) => T): T[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw mismatch(v, where, "slice");
  return v.map(each);
}

export function stringList(o: JsonObject, name: string, where: string): string[] {
  return list(o, name, where, (v) => {
    if (v === null) return "";
    if (typeof v !== "string") throw mismatch(v, `${where}.${name}`, "string");
    return v;
  });
}

// 時刻の JSON(RFC 3339)。秒の小数は何桁でもよく、Date に入るミリ秒までを使う。
const rfc3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2}):(\d{2}))$/;

// 時刻のゼロ値(0001-01-01T00:00:00Z)。
export function zeroTime(): Date {
  return new Date("0001-01-01T00:00:00Z");
}

// RFC 3339 の時刻を読む。月・日・時・分・秒が範囲の外なら投げる。
export function parseTime(s: string): Date {
  const m = rfc3339.exec(s);
  if (m === null) throw new Error(`parsing time ${quote(s)} as "2006-01-02T15:04:05Z07:00"`);
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = Number((m[7] ?? "").padEnd(3, "0").slice(0, 3));
  const days = mo === 2 ? (leap(y) ? 29 : 28) : [4, 6, 9, 11].includes(mo) ? 30 : 31;
  if (mo < 1 || mo > 12) throw outOfRange(s, "month");
  if (d < 1 || d > days) throw outOfRange(s, "day");
  if (h > 23) throw outOfRange(s, "hour");
  if (mi > 59) throw outOfRange(s, "minute");
  if (sec > 59) throw outOfRange(s, "second");
  let offset = 0;
  if (m[8] !== undefined) {
    const oh = Number(m[9]);
    const om = Number(m[10]);
    if (oh > 23 || om > 59) throw new Error(`parsing time ${quote(s)}: time zone offset out of range`);
    offset = (m[8] === "-" ? -1 : 1) * (oh * 60 + om) * 60_000;
  }
  const t = new Date(0);
  t.setUTCFullYear(y, mo - 1, d);
  t.setUTCHours(h, mi, sec, ms);
  return new Date(t.getTime() - offset);
}

function leap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function outOfRange(s: string, what: string): Error {
  return new Error(`parsing time ${quote(s)}: ${what} out of range`);
}

// name の項目を時刻として読む。無い項目と null はゼロ値。
export function time(o: JsonObject, name: string, where: string): Date {
  const v = field(o, name);
  if (v === undefined || v === null) return zeroTime();
  if (typeof v !== "string") throw mismatch(v, `${where}.${name}`, "time.Time");
  return parseTime(v);
}

// RFC 3339、UTC、秒の小数は末尾の 0 を落とし、0 なら書かない形にする。
export function formatTime(t: Date): string {
  const iso = t.toISOString(); // 2026-12-20T01:02:03.450Z
  const [head, frac] = iso.slice(0, -1).split(".") as [string, string | undefined];
  const trimmed = (frac ?? "").replace(/0+$/, "");
  return trimmed === "" ? `${head}Z` : `${head}.${trimmed}Z`;
}
