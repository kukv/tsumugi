// JSON として読んだ道具の入力(unknown)から値を取り出す。Go の json.Unmarshal で構造体に読むのに合わせ、
// 無い項目と null はゼロ値、型の違う項目は失敗にする。
import type { Maybe } from "../maybe";

export type JsonObject = Readonly<Record<string, unknown>>;

const failed = { ok: false } as const;

// オブジェクトとして読む。null は項目の無いオブジェクトとみなす。
export function readObject(value: unknown): Maybe<JsonObject> {
  if (value === null) return { ok: true, value: {} };
  if (typeof value !== "object" || Array.isArray(value)) return failed;
  return { ok: true, value: value as JsonObject };
}

export function readArray(value: unknown): Maybe<readonly unknown[]> {
  if (value === null || value === undefined) return { ok: true, value: [] };
  return Array.isArray(value) ? { ok: true, value } : failed;
}

export function readString(value: unknown): Maybe<string> {
  if (value === null || value === undefined) return { ok: true, value: "" };
  return typeof value === "string" ? { ok: true, value } : failed;
}

export function readBoolean(value: unknown): Maybe<boolean> {
  if (value === null || value === undefined) return { ok: true, value: false };
  return typeof value === "boolean" ? { ok: true, value } : failed;
}
