// つないだ相手とやり取りする 1 通と、通信の番号。
// 1 通は JSON 1 行。届いた中身は、エラーの文と cause に入れない。
import { ValidationError } from "../errors";

export type Message =
  | { readonly type: "pair"; readonly version: number; readonly secret: string }
  | { readonly type: "paired" }
  | { readonly type: "hello"; readonly protocols: readonly number[]; readonly name: string }
  | { readonly type: "ping" }
  // 送った PC が、受けた PC を取り消した
  | { readonly type: "revoked" };

const maxNameLength = 64;
const unnamed = "名前の分からない PC";

function malformed(): ValidationError {
  return new ValidationError("受け取った通信の形が正しくありません");
}

function decode(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    // JSON.parse のエラーの文は入力を含むので、cause にしない
    throw malformed();
  }
}

// 相手の名前は画面に出すので、見えない文字と前後の空白を除き、重ねる記号を減らして切る。
export function cleanName(raw: string): string {
  const visible = raw
    // 点字の空白は、表示されない文字の分類に入らないので足す
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/gu, "")
    // 重ねる記号が続くと、ほかの行にはみ出して表示される
    .replace(/(\p{M}{3})\p{M}+/gu, "$1")
    .replace(/^\p{Zs}+/u, "");
  // 切った位置が空白の後ろになることがあるので、末尾は切ってから落とす
  const name = [...visible]
    .slice(0, maxNameLength)
    .join("")
    .replace(/\p{Zs}+$/u, "");
  return name === "" ? unnamed : name;
}

// 新しい版が足した種類と項目で切れないように、知らない type は "unknown"、知らない項目は落とす。
export function parseMessage(line: string): Message | "unknown" {
  const value = decode(line);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw malformed();
  const { type, version, secret, protocols, name } = value as Record<string, unknown>;
  if (typeof type !== "string") throw malformed();
  switch (type) {
    case "pair":
      if (typeof version !== "number" || !Number.isInteger(version) || typeof secret !== "string") throw malformed();
      return { type, version, secret };
    case "paired":
    case "ping":
    case "revoked":
      return { type };
    case "hello":
      if (!Array.isArray(protocols) || !protocols.every((p): p is number => Number.isInteger(p))) throw malformed();
      if (typeof name !== "string") throw malformed();
      return { type, protocols, name: cleanName(name) };
    default:
      return "unknown";
  }
}

// この版が対応する通信の番号。
export const protocols: readonly number[] = [1];

export type Negotiated =
  | { readonly kind: "ok"; readonly protocol: number }
  | { readonly kind: "update"; readonly who: "self" | "peer" };

// 共通で一番大きい番号を選ぶ。共通が無ければ、最大の番号が小さいほうが更新する側。
export function negotiate(own: readonly number[], theirs: readonly number[]): Negotiated {
  const common = own.filter((p) => theirs.includes(p));
  if (common.length > 0) return { kind: "ok", protocol: Math.max(...common) };
  return { kind: "update", who: Math.max(...own) < Math.max(...theirs) ? "self" : "peer" };
}
