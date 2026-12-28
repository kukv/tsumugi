// 保存の形(zod のスキーマ)を組む部品。
// 行のスキーマは、読んだ値を「書き出す形」にそろえる: 無い項目と null は既定の値、空なら書かない項目は undefined、知らない項目は落とす。
// 項目はスキーマに書いた順に並ぶので、行を JSON.stringify すれば、決まった順と省き方の JSON になる。
//
// 区分や ID の値はここで確かめず、domain の型に直すときに確かめる。
// ここで弾くと、知らない値が 1 つあるだけでファイルの全体が壊れているとみなされる(entries の行を除く)。
import { z } from "zod";
import { errorText } from "../../domain/errors";
import { compare } from "../../domain/strings";

// 1 行。null は項目の無い行とみなす。
export function row<S extends z.ZodRawShape>(shape: S) {
  return z.preprocess((v) => v ?? {}, z.object(shape));
}

// いつも書く文字列。無ければ空。
export const text = z
  .string()
  .nullish()
  .transform((v) => v ?? "");

// 空なら書かない文字列。空と無いことは区別しない。
export const optionalText = z
  .string()
  .nullish()
  .transform((v) => v || undefined);

// いつも書く真偽値。無ければ false。
export const flag = z
  .boolean()
  .nullish()
  .transform((v) => v ?? false);

// true のときだけ書く真偽値。
export const onlyTrue = z
  .boolean()
  .nullish()
  .transform((v) => v || undefined);

// false のときだけ書く真偽値。無ければ true の意味になる。
export const onlyFalse = z
  .boolean()
  .nullish()
  .transform((v) => (v === false ? v : undefined));

export const integer = z
  .int()
  .nullish()
  .transform((v) => v ?? 0);

export const number = z
  .number()
  .nullish()
  .transform((v) => v ?? 0);

// いつも書く一覧。無ければ空。
export function list<T extends z.ZodType>(item: T) {
  return z
    .array(item)
    .nullish()
    .transform((v) => v ?? []);
}

// 一覧の 1 件。読めない行は、書き戻すときに失わないよう、元の JSON のまま持つ。
export type Entry<T> = { readonly row: T } | Unreadable;
export type Unreadable = { readonly raw: unknown; readonly reason: string };

// 1 件ずつ読む一覧。形が違う行と check が投げる行だけを読めない行にして、残りを読む。
export function entries<T extends z.ZodType>(item: T, check: (row: z.infer<T>) => unknown) {
  return list(
    z.unknown().transform((raw): Entry<z.infer<T>> => {
      try {
        const row = parse(item, raw);
        check(row);
        return { row };
      } catch (e) {
        return { raw, reason: errorText(e) };
      }
    }),
  );
}

// 読めた行だけを、並びのまま返す。
export function rowsOf<T>(es: readonly Entry<T>[]): T[] {
  return es.flatMap((e) => ("row" in e ? [e.row] : []));
}

// 読めない行だけを、並びのまま返す。
export function unreadableOf<T>(es: readonly Entry<T>[]): Unreadable[] {
  return es.flatMap((e) => ("row" in e ? [] : [e]));
}

// 書き出す JSON の値にする。読めない行は元のまま。
export function toJSON<T>(es: readonly Entry<T>[]): unknown[] {
  return es.map((e) => ("row" in e ? e.row : e.raw));
}

// row を、match に当たる行と置き換える。無ければ末尾に足す。
export function put<T>(es: Entry<T>[], row: T, match: (r: T) => boolean): void {
  const i = es.findIndex((e) => "row" in e && match(e.row));
  if (i >= 0) es[i] = { row };
  else es.push({ row });
}

// 読めない行の文字列の項目を返す。無いか、空か、文字列でなければ undefined。
export function textOf(u: Unreadable, key: string): string | undefined {
  if (typeof u.raw !== "object" || u.raw === null) return undefined;
  const v = (u.raw as Readonly<Record<string, unknown>>)[key];
  return typeof v === "string" && v !== "" ? v : undefined;
}

// 空なら書かない一覧。
export function optionalList<T extends z.ZodType>(item: T) {
  return z.array(item).nullish().transform(unlessEmpty);
}

export function unlessEmpty<T>(v: T[] | null | undefined): T[] | undefined {
  return v && v.length > 0 ? v : undefined;
}

// 時刻(RFC 3339)。書き出す形(UTC、ミリ秒まで)の文字列にそろえる。無ければ時刻のゼロ値。
export const time = z.iso
  .datetime({ offset: true })
  .nullish()
  .transform((v) => (v ? formatTime(new Date(toMillis(v))) : "0001-01-01T00:00:00Z"));

// 秒の小数を 3 桁に切りそろえる。前の版はナノ秒まで書いた。
// 桁の多い小数を Date にそのまま渡すと、bun が違うミリ秒にすることがある(.0970010049 が 970 ミリ秒になる)。
function toMillis(v: string): string {
  return v.replace(/\.\d+/, (f) => f.slice(0, 4));
}

// RFC 3339、UTC、秒の小数は末尾の 0 を落とし、0 なら書かない形にする。
export function formatTime(t: Date): string {
  return t.toISOString().replace(/\.?0+Z$/, "Z");
}

// 項目をキーの順に並べたオブジェクトにする。空なら undefined。
export function sorted<T>(entries: Iterable<readonly [string, T]>): Record<string, T> | undefined {
  const list = [...entries].sort(([a], [b]) => compare(a, b));
  return list.length > 0 ? Object.fromEntries(list) : undefined;
}

// v を schema で読む。形が違えば、どの項目がどう違うかを文にして投げる。
export function parse<S extends z.ZodType>(schema: S, v: unknown): z.infer<S> {
  const r = schema.safeParse(v);
  if (r.success) return r.data;
  const lines = r.error.issues.map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message));
  throw new Error(lines.join("、"), { cause: r.error });
}
