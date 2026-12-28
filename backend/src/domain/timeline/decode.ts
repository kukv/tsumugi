// JSON として読んだ道具の入力(unknown)から値を取り出す。前の版から引き継いだ読み方で、
// 無い項目と null はゼロ値、型の違う項目は undefined(失敗)にする。

export type JsonObject = Readonly<Record<string, unknown>>;

// オブジェクトとして読む。null は項目の無いオブジェクトとみなす。
export function readObject(value: unknown): JsonObject | undefined {
  if (value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as JsonObject;
}

export function readArray(value: unknown): readonly unknown[] | undefined {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : undefined;
}

export function readString(value: unknown): string | undefined {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : undefined;
}

export function readBoolean(value: unknown): boolean | undefined {
  if (value === null || value === undefined) return false;
  return typeof value === "boolean" ? value : undefined;
}
