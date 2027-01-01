// codex app-server から届いた JSON の読み方。形は信じきらず、型が違う項目は無いものとして読む。
export type Obj = Readonly<Record<string, unknown>>;

// JSON のオブジェクト(配列と null を除く)でなければ空のオブジェクト。
export function obj(v: unknown): Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {};
}

// 文字列でなければ空。
export function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

// 有限の数でなければ undefined。
export function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

// 配列でなければ空。
export function arr(v: unknown): readonly unknown[] {
  return Array.isArray(v) ? v : [];
}
