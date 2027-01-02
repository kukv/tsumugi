// つないだ相手とやり取りする 1 通と、通信の番号。
// 1 通は JSON 1 行。届いた中身は、エラーの文と cause に入れない。
import { ValidationError } from "../errors";

// この版の知っている、相手への頼み。
const knownOperations = ["tasks", "timeline", "send"] as const;
export type Operation = (typeof knownOperations)[number];

// この版が相手に許し、こちらからも頼む操作。
export const operations: readonly Operation[] = ["tasks", "timeline", "send"];

// denied は送信の許可が無い、unavailable はそのエージェントに送れない、uncertain は届いたか分からない
// 知らない理由は failed(届いていない)と読まれるので、届いたかもしれない意味の理由を足すときは注意する
const refusedReasons = ["unsupported", "busy", "failed", "not_found", "denied", "unavailable", "uncertain"] as const;
export type RefusedReason = (typeof refusedReasons)[number];

export type Message =
  | { readonly type: "pair"; readonly version: number; readonly secret: string }
  | { readonly type: "paired" }
  | {
      readonly type: "hello";
      readonly protocols: readonly number[];
      readonly name: string;
      readonly operations: readonly Operation[];
    }
  | { readonly type: "ping" }
  // 送った PC が、受けた PC を取り消した
  | { readonly type: "revoked" }
  // operation は知らない値も通す。答える側が unsupported で断るため。agent は会話を頼むか、文を送るエージェントの ID。
  // text と sendId は送信の文と、1 通を見分ける ID
  | {
      readonly type: "request";
      readonly id: number;
      readonly operation: string;
      readonly agent?: string | undefined;
      readonly text?: string | undefined;
      readonly sendId?: string | undefined;
    }
  // body は返事の JSON を split したもの。last が最後の 1 通
  | { readonly type: "response"; readonly id: number; readonly body: string; readonly last: boolean }
  | { readonly type: "refused"; readonly id: number; readonly reason: RefusedReason }
  | { readonly type: "changed"; readonly operation: string; readonly agent?: string | undefined };

const maxNameLength = 64;
// 届いたエージェントの ID の長さの上限(UTF-16)。
const maxAgentLength = 128;
const unnamed = "名前の分からない PC";
// 送る文と送信の ID の長さの上限(コードポイント)。一番膨らんでも、1 通が通信の上限に収まる
export const maxSendLength = 10_000;
const maxSendIDLength = 64;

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

// 相手から届いた文字列は画面に出すので、見えない文字と前後の空白を除き、重ねる記号を減らして、
// max 文字(コードポイント)で切る。
export function visibleText(raw: string, max: number): string {
  const visible = raw
    // 点字の空白は、表示されない文字の分類に入らないので足す
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/gu, "")
    // 重ねる記号が続くと、ほかの行にはみ出して表示される
    .replace(/(\p{M}{3})\p{M}+/gu, "$1")
    .replace(/^\p{Zs}+/u, "");
  // 切った位置が空白の後ろになることがあるので、末尾は切ってから落とす
  return [...visible]
    .slice(0, max)
    .join("")
    .replace(/\p{Zs}+$/u, "");
}

// 相手の PC の名前。
export function cleanName(raw: string): string {
  return visibleText(raw, maxNameLength) || unnamed;
}

function isID(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

function isAgentID(v: unknown): v is string {
  return typeof v === "string" && v !== "" && v.length <= maxAgentLength;
}

// 相手に頼むエージェントの ID を、送る前に確かめる。形は相手の決めるものなので、長さだけを見る。
export function checkAgentID(id: string): void {
  if (!isAgentID(id)) throw new ValidationError("エージェントの ID が正しくありません");
}

function agentID(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (!isAgentID(v)) throw malformed();
  return v;
}

// コードポイントで max を超えるか。巨大な文字列は配列に展開しない。
function longerThan(s: string, max: number): boolean {
  return s.length > max && (s.length > max * 2 || [...s].length > max);
}

// 見える文字。画面にも同じ 1 行を置いて判定をそろえる
const visible = /[^\p{White_Space}\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800\ufff9-\ufffb]/u;

function isSendText(text: string | undefined): boolean {
  return text !== undefined && !longerThan(text, maxSendLength) && visible.test(text);
}

function isSendID(sendId: string | undefined): boolean {
  return sendId !== undefined && sendId !== "" && !longerThan(sendId, maxSendIDLength);
}

// 相手に送る 1 通として正しいか。送る側と答える側で同じ判定にする。
export function isSend(text: string | undefined, sendId: string | undefined): boolean {
  return isSendText(text) && isSendID(sendId);
}

export function checkSend(text: string, sendId: string): void {
  if (!isSendText(text)) {
    throw new ValidationError(`文は 1〜${maxSendLength.toLocaleString("en-US")} 文字で入力してください`);
  }
  if (!isSendID(sendId)) throw new ValidationError("送信の ID が正しくありません");
}

function optionalString(v: unknown): string | undefined {
  if (v !== undefined && typeof v !== "string") throw malformed();
  return v;
}

// 新しい版が足した種類と項目で切れないように、知らない type は "unknown"、知らない項目は落とす。
export function parseMessage(line: string): Message | "unknown" {
  const value = decode(line);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw malformed();
  const fields = value as Record<string, unknown>;
  const { type, version, secret, protocols, name, id, operation, body, last, reason, agent } = fields;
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
      // 前の版の相手は送らないので、知っている値だけを残し、断らない
      const theirs: unknown = fields["operations"];
      return {
        type,
        protocols,
        name: cleanName(name),
        operations: knownOperations.filter((o) => Array.isArray(theirs) && theirs.includes(o)),
      };
    case "request":
      if (!isID(id) || typeof operation !== "string") throw malformed();
      // 長さと空は、答える側が断る。ここで切ると接続が切れる
      return {
        type,
        id,
        operation,
        agent: agentID(agent),
        text: optionalString(fields["text"]),
        sendId: optionalString(fields["sendId"]),
      };
    case "response":
      if (!isID(id) || typeof body !== "string" || typeof last !== "boolean") throw malformed();
      return { type, id, body, last };
    case "refused":
      if (!isID(id) || typeof reason !== "string") throw malformed();
      return { type, id, reason: refusedReasons.find((r) => r === reason) ?? "failed" };
    case "changed":
      if (typeof operation !== "string") throw malformed();
      return { type, operation, agent: agentID(agent) };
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
