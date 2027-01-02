// つないだ相手に渡す会話。
// 発言、添付、許可確認、道具の ID と、道具の入出力の全体は渡さないので、項目は 1 つずつ選んで詰める(tasks.ts と同じ)。
import { ValidationError } from "../errors";
import type * as timeline from "../timeline/timeline";
import { maxBodyLength } from "./parts";
import { visibleText } from "./protocol";

const maxItems = 200;
// 会話全体と 1 文の長さ(コードポイント)。
const maxTotalLength = 200_000;
const maxTextLength = 20_000;
// 作業の 1 項目に入れる道具の数と文字数。超える分は次の項目に分ける。
const maxTools = 100;
const maxWorkLength = 50_000;
const maxNameLength = 200;
const maxAttachments = 100;
const maxQuestions = 20;
const maxOptions = 20;
// 質問の 1 項目の文を合わせた長さ。制御文字は JSON で 6 倍になるので、1 項目が maxBodyLength を超えないようにする。
const maxQuestionLength = 50_000;
// 要約の長さ。
const maxSummaryLength = 200;
const maxPermissionInputLength = 2_000;

// コマンドや選択肢を、別のものに見せられないようにする。
const disguising = /(?![\n\t])[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

// 表示の向きを変える文字と、改行とタブ以外の制御文字を除く。
function stripDisguising(s: string): string {
  return s.replace(disguising, "");
}

// 改行とタブ、絵文字や言葉の表示に要るものは残す。表示される文字もあるので、書式の文字をまとめては除かない。
const unseen =
  /(?![\n\t\u200c\u200d\p{Variation_Selector}])[\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]/gu;

// 受ける文から、画面に出ない文字を除く。画面に見えるものと、エージェントに渡るものをそろえる。
export function sentText(s: string): string {
  return s.replace(unseen, "");
}

const textMark = "…（以下略）";
const summaryMark = "…";

export type SharedTool = {
  readonly name: string;
  readonly label: string;
  readonly input: string;
  readonly output: string;
  readonly isError: boolean;
  readonly done: boolean;
  readonly peer: string;
  readonly text: string;
};

export type SharedQuestion = {
  readonly text: string;
  readonly header: string;
  readonly multiSelect: boolean;
  readonly options: readonly { readonly label: string; readonly description: string }[];
  readonly answer: string | undefined;
};

export type SharedItem =
  | {
      readonly kind: "message";
      readonly at: Date;
      readonly role: timeline.Role | undefined;
      readonly text: string;
      readonly from?: string | undefined;
      readonly to?: string | undefined;
      readonly failure?: string | undefined;
      readonly attachments: readonly string[];
      // 別の PC から届いた文。送った PC(3 台目もある)の名前は渡さない
      readonly via?: true | undefined;
    }
  | { readonly kind: "work"; readonly at: Date; readonly tools: readonly SharedTool[] }
  | {
      readonly kind: "permission";
      readonly at: Date;
      readonly toolName: string;
      readonly input: string;
      readonly status: timeline.PermissionStatus;
    }
  | {
      readonly kind: "question";
      readonly at: Date;
      readonly status: timeline.PermissionStatus;
      readonly questions: readonly SharedQuestion[];
    }
  | { readonly kind: "error"; readonly at: Date; readonly text: string }
  | { readonly kind: "compacted" | "cleared"; readonly at: Date }
  // この版の知らない種類
  | { readonly kind: "unsupported"; readonly at: Date };

export type SharedTimeline = {
  // 全部か一部を省いた、元の項目の数
  readonly omitted: number;
  readonly items: readonly SharedItem[];
};

// 新しいほうから上限まで詰めて、古い順に返す。上限に当たったら、そこより古い項目は全部省く。
export function shareTimeline(items: readonly timeline.Item[]): SharedTimeline {
  const kept: SharedItem[] = [];
  let length = 0;
  // omitted の桁が一番多いときの大きさから数え始める
  let size = JSON.stringify({ omitted: items.length, items: [] }).length;
  for (const [i, item] of items.toReversed().entries()) {
    for (const shared of shareItem(item).toReversed()) {
      const itemLength = textLength(shared);
      const itemSize = JSON.stringify(shared).length + (kept.length > 0 ? 1 : 0);
      const full = kept.length === maxItems || length + itemLength > maxTotalLength || size + itemSize > maxBodyLength;
      if (full && kept.length > 0) return { omitted: items.length - i, items: kept.toReversed() };
      kept.push(shared);
      length += itemLength;
      size += itemSize;
    }
  }
  return { omitted: 0, items: kept.toReversed() };
}

// 作業は分けるので、複数になる。
function shareItem(item: timeline.Item): SharedItem[] {
  const { at } = item;
  switch (item.kind) {
    case "message":
      return [
        {
          kind: "message",
          at,
          role: item.role,
          text: cut(item.text, maxTextLength),
          from: optional(item.from, shortName),
          to: optional(item.to, shortName),
          failure: optional(item.failure, (s) => cut(s, maxTextLength)),
          attachments: (item.attachments ?? []).slice(0, maxAttachments).map((a) => shortName(a.name.toString())),
          via: optional(item.via, () => true as const),
        },
      ];
    case "work":
      return groupTools(item.tools).map((tools) => ({ kind: "work", at, tools }));
    case "permission":
      return [
        {
          kind: "permission",
          at,
          toolName: shortName(item.toolName),
          input: inputSummary(item.input, maxPermissionInputLength),
          status: item.permission,
        },
      ];
    case "question":
      return [{ kind: "question", at, status: item.permission, questions: shareQuestions(item) }];
    case "error":
      return [{ kind: "error", at, text: cut(item.text, maxTextLength) }];
    case "compacted":
    case "cleared":
      return [{ kind: item.kind, at }];
    default:
      return item satisfies never;
  }
}

function groupTools(tools: readonly timeline.Tool[]): SharedTool[][] {
  const groups: SharedTool[][] = [];
  let group: SharedTool[] = [];
  let length = 0;
  for (const t of tools) {
    const shared = shareTool(t);
    const toolLength = textLength(shared);
    if (group.length === maxTools || (group.length > 0 && length + toolLength > maxWorkLength)) {
      groups.push(group);
      group = [];
      length = 0;
    }
    group.push(shared);
    length += toolLength;
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

function shareTool(t: timeline.Tool): SharedTool {
  return {
    name: shortName(t.name),
    label: shortName(t.label()),
    input: inputSummary(t.input, maxSummaryLength),
    output: firstLine(t.output),
    isError: t.isError,
    done: t.done,
    peer: shortName(t.peer),
    text: cut(t.text, maxTextLength),
  };
}

function shareQuestions(item: timeline.QuestionItem): SharedQuestion[] {
  let rest = maxQuestionLength;
  const take = (s: string) => {
    const max = Math.min(rest, maxTextLength);
    rest -= textLength(s.slice(0, cutEnd(s, max)));
    return cut(s, max);
  };
  return item.questions.slice(0, maxQuestions).map((q) => ({
    text: take(q.text),
    header: take(q.header),
    multiSelect: q.multiSelect,
    options: q.options.slice(0, maxOptions).map((o) => ({ label: take(o.label), description: take(o.description) })),
    answer: optional(item.answers?.get(q.text), take),
  }));
}

// 画面の見出し(frontend の summary.ts の inputText)と同じ部分を渡す。オブジェクトなら最初の文字列の値。
function inputSummary(input: unknown, max: number): string {
  if (input === null || input === undefined) return "";
  if (typeof input === "object" && !Array.isArray(input)) {
    const values = Object.values(input);
    if (values.length === 0) return "";
    const first = values.find((v): v is string => typeof v === "string");
    if (first !== undefined) return cut(first, max, summaryMark);
  }
  return cut(JSON.stringify(input), max, summaryMark);
}

function firstLine(output: string): string {
  const end = output.indexOf("\n");
  const line = end < 0 ? output : output.slice(0, end).replace(/\r$/, "");
  return cut(line, maxSummaryLength, summaryMark);
}

// s の先頭 max コードポイントが終わる位置(UTF-16)。毎秒呼ばれうるので、巨大な文字列を配列に展開しない。
function cutEnd(s: string, max: number): number {
  if (s.length <= max) return s.length;
  let end = 0;
  for (let n = 0; n < max && end < s.length; n++) end += (s.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
  return end;
}

function cut(s: string, max: number, mark = textMark): string {
  const end = cutEnd(s, max);
  return end < s.length ? s.slice(0, end) + mark : s;
}

function shortName(s: string): string {
  return cut(s, maxNameLength, "");
}

function optional<T, U>(v: T | undefined, f: (v: T) => U): U | undefined {
  return v === undefined ? undefined : f(v);
}

// 渡す文字の数(コードポイント)。区分の値は数えない。切ったあとの項目に使う。
function textLength(v: unknown, key = ""): number {
  if (typeof v === "string") return key === "kind" || key === "role" || key === "status" ? 0 : [...v].length;
  if (typeof v !== "object" || v === null) return 0;
  return Object.entries(v).reduce((n, [k, x]) => n + textLength(x, k), 0);
}

export function formatTimeline(t: SharedTimeline): string {
  return JSON.stringify(t);
}

// 届いた会話を読む。知らない項目は落とし、知らない種類は unsupported にする。
// 形が違うか、渡す側の上限を超えていれば ValidationError(文にも cause にも中身を入れない)。
export function parseTimeline(text: string): SharedTimeline {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // JSON.parse のエラーの文は入力を含むので、cause にしない
    throw malformed();
  }
  const { omitted, items } = record(value);
  if (typeof omitted !== "number" || !Number.isSafeInteger(omitted) || omitted < 0) throw malformed();
  const parsed = list(items, maxItems).map(parseItem);
  // 渡す側は、1 項目だけなら合計を見ない
  if (parsed.length > 1 && parsed.reduce((n, item) => n + textLength(item), 0) > maxTotalLength) throw malformed();
  return { omitted, items: parsed };
}

function parseItem(value: unknown): SharedItem {
  const fields = record(value);
  const kind = string(fields["kind"]);
  const at = time(fields["at"]);
  switch (kind) {
    case "message": {
      const { role, text, from, to, failure, attachments, via } = fields;
      return {
        kind,
        at,
        role: optional(role, parseRole),
        text: body(text),
        from: optional(from, receivedName),
        to: optional(to, receivedName),
        failure: optional(failure, (v) => body(v)),
        attachments: list(attachments, maxAttachments).map(receivedName),
        via: via === true ? true : undefined,
      };
    }
    case "work":
      return { kind, at, tools: list(fields["tools"], maxTools).map(parseTool) };
    case "permission": {
      const { toolName, input } = fields;
      const status = parseStatus(fields["status"]);
      if (status === undefined) break;
      return {
        kind,
        at,
        toolName: receivedName(toolName),
        input: body(input, maxPermissionInputLength, summaryMark),
        status,
      };
    }
    case "question": {
      const status = parseStatus(fields["status"]);
      if (status === undefined) break;
      return { kind, at, status, questions: list(fields["questions"], maxQuestions).map(parseQuestion) };
    }
    case "error":
      return { kind, at, text: body(fields["text"]) };
    case "compacted":
    case "cleared":
      return { kind, at };
  }
  return { kind: "unsupported", at };
}

function parseTool(value: unknown): SharedTool {
  const { name, label, input, output, isError, done, peer, text } = record(value);
  return {
    name: receivedName(name),
    label: receivedName(label),
    input: body(input, maxSummaryLength, summaryMark),
    output: body(output, maxSummaryLength, summaryMark),
    isError: boolean(isError),
    done: boolean(done),
    peer: receivedName(peer),
    text: body(text),
  };
}

function parseQuestion(value: unknown): SharedQuestion {
  const { text, header, multiSelect, options, answer } = record(value);
  return {
    text: body(text),
    header: body(header),
    multiSelect: boolean(multiSelect),
    options: list(options, maxOptions).map((o) => {
      const { label, description } = record(o);
      return { label: body(label), description: body(description) };
    }),
    answer: optional(answer, (v) => body(v)),
  };
}

// 知らない話し手は、話し手の無い発言にする
function parseRole(v: unknown): timeline.Role | undefined {
  const raw = string(v);
  return raw === "user" || raw === "assistant" ? raw : undefined;
}

// Record にして、状態が増えたら型で気づけるようにする
const statuses: Record<timeline.PermissionStatus, true> = { pending: true, allow: true, deny: true, expired: true };

function parseStatus(v: unknown): timeline.PermissionStatus | undefined {
  const raw = string(v);
  return Object.hasOwn(statuses, raw) ? (raw as timeline.PermissionStatus) : undefined;
}

function malformed(): ValidationError {
  return new ValidationError("受け取った会話の形が正しくありません");
}

function record(v: unknown): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw malformed();
  return v as Record<string, unknown>;
}

function list(v: unknown, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) throw malformed();
  return v;
}

function string(v: unknown): string {
  if (typeof v !== "string") throw malformed();
  return v;
}

function boolean(v: unknown): boolean {
  if (typeof v !== "boolean") throw malformed();
  return v;
}

function time(v: unknown): Date {
  const raw = string(v);
  const at = new Date(raw);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(raw) || Number.isNaN(at.getTime())) throw malformed();
  return at;
}

// 長さは届いたままで確かめる。
function body(v: unknown, max = maxTextLength, mark = textMark): string {
  const s = string(v);
  if (cutEnd(s, max + [...mark].length) < s.length) throw malformed();
  return stripDisguising(s);
}

function receivedName(v: unknown): string {
  return visibleText(string(v), maxNameLength);
}
