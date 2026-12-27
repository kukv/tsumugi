// 記録を画面の項目(Item)に組む規則。
import type * as attachment from "../attachment/attachment";
import { quote, ValidationError } from "../errors";
import type { Maybe } from "../maybe";
import { readObject, readString } from "./decode";
import * as event from "./event";
import { parseQuestions, type Question } from "./question";
import { current } from "./rewrite";

// 画面の項目の種類。
export type ItemKind = "message" | "work" | "permission" | "question" | "error" | "compacted" | "cleared";

export const itemMessage: ItemKind = "message";
export const itemWork: ItemKind = "work";
export const itemPermission: ItemKind = "permission";
export const itemQuestion: ItemKind = "question";
export const itemError: ItemKind = "error";
// 会話が圧縮された所の目印。文は画面が決める。
export const itemCompacted: ItemKind = "compacted";
// 会話がクリアされた所の目印。文は画面が決める。
export const itemCleared: ItemKind = "cleared";

export function parseItemKind(raw: string): ItemKind {
  switch (raw) {
    case itemMessage:
    case itemWork:
    case itemPermission:
    case itemQuestion:
    case itemError:
    case itemCompacted:
    case itemCleared:
      return raw;
  }
  throw new ValidationError(`時系列の項目の種類 ${quote(raw)} が正しくありません`);
}

// 述語の名前は、同じ timeline の Kind と Outcome の述語(isMessage、isExpired など)とぶつからないように
// ItemKind は isItem、PermissionStatus は isPermission を前に付ける(Kind の述語と名前がぶつからないように)。
export function isItemMessage(k: ItemKind): boolean {
  return k === itemMessage;
}
export function isItemWork(k: ItemKind): boolean {
  return k === itemWork;
}
export function isItemPermission(k: ItemKind): boolean {
  return k === itemPermission;
}
export function isItemQuestion(k: ItemKind): boolean {
  return k === itemQuestion;
}
export function isItemError(k: ItemKind): boolean {
  return k === itemError;
}

// 許可確認の項目の状態。permission と question でない項目では空。
export type PermissionStatus = "pending" | "allow" | "deny" | "expired";

export const permissionPending: PermissionStatus = "pending";
export const permissionAllowed: PermissionStatus = "allow";
export const permissionDenied: PermissionStatus = "deny";
export const permissionExpired: PermissionStatus = "expired";

export function parsePermissionStatus(raw: string): PermissionStatus {
  switch (raw) {
    case permissionPending:
    case permissionAllowed:
    case permissionDenied:
    case permissionExpired:
      return raw;
  }
  throw new ValidationError(`許可確認の状態 ${quote(raw)} が正しくありません`);
}

export function isPermissionPending(s: PermissionStatus | ""): boolean {
  return s === permissionPending;
}
export function isPermissionAllowed(s: PermissionStatus | ""): boolean {
  return s === permissionAllowed;
}
export function isPermissionDenied(s: PermissionStatus | ""): boolean {
  return s === permissionDenied;
}
export function isPermissionExpired(s: PermissionStatus | ""): boolean {
  return s === permissionExpired;
}

// tsumugi の ws の道具の名前(アプリの中で動く MCP サーバー tsumugi が出す)。

// エージェントとリードがメッセージを送る道具。
export const toolWsMsg = "mcp__tsumugi__ws_msg";
// 同じタスクのエージェントの一覧を見る道具。
export const toolWsLs = "mcp__tsumugi__ws_ls";
// リードがエージェントを作る道具。
export const toolWsSpawn = "mcp__tsumugi__ws_spawn";
// リードがタスクにリポを足す道具。
export const toolWsAdd = "mcp__tsumugi__ws_add";
// エージェントが担当の worktree にブランチを切る道具。
export const toolWsBranch = "mcp__tsumugi__ws_branch";
// エージェントが spec をリードに送り、承認を求める道具。
export const toolWsSpec = "mcp__tsumugi__ws_spec";
// 道具ではなく、リードに届いたエージェントの文の行。
export const toolReceived = "tsumugi:received";
// 道具ではなく、アプリがリードに届けた知らせ(昇格の引き継ぎ、PR の依頼など)の行。名前は最初に作った引き継ぎのまま。
export const toolHandoff = "tsumugi:handoff";

// ws の道具の、画面に出す名前。ws_msg が作業に残るのは入力が読めなかったときだけ。
const toolLabels: ReadonlyMap<string, string> = new Map([
  [toolWsMsg, "メッセージを送信"],
  [toolWsLs, "エージェントの一覧"],
  [toolWsSpawn, "エージェントを作成"],
  [toolWsAdd, "リポジトリを追加"],
  [toolWsBranch, "ブランチを作成"],
  [toolReceived, "メッセージを受信"],
  [toolHandoff, "アプリからの知らせ"],
]);

// Tool の組み立てに使う値。name のほかは、書かなければゼロ値になる。
export type ToolInit = {
  readonly name: string;
  readonly id?: string;
  readonly input?: unknown;
  readonly output?: string;
  readonly isError?: boolean;
  readonly done?: boolean;
  readonly peer?: string;
  readonly text?: string;
};

// work の中の 1 行。ふつうは 1 回の道具の呼び出し。
// リードの会話では、エージェントとのやり取り(作った指示、送った文、届いた文)も行にし、peer と text を持つ。
export class Tool {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  readonly output: string;
  readonly isError: boolean;
  readonly done: boolean;
  readonly peer: string; // やり取りの相手のエージェント名。やり取りでなければ空
  readonly text: string; // やり取りの本文(行を開くと読める)。やり取りでなければ空

  constructor(init: ToolInit) {
    this.id = init.id ?? "";
    this.name = init.name;
    this.input = init.input ?? null;
    this.output = init.output ?? "";
    this.isError = init.isError ?? false;
    this.done = init.done ?? false;
    this.peer = init.peer ?? "";
    this.text = init.text ?? "";
  }

  // 画面に出す道具の名前。tsumugi の ws の道具は利用者向けの名前にし、ほかは CLI の名前のまま。
  label(): string {
    return toolLabels.get(this.name) ?? this.name;
  }
}

// Item の組み立てに使う値。kind のほかは、書かなければゼロ値になる。
export type ItemInit = {
  readonly kind: ItemKind;
  readonly at?: Date;
  readonly role?: event.Role | "";
  readonly text?: string;
  readonly from?: string;
  readonly to?: string;
  readonly tools?: readonly Tool[];
  readonly requestID?: string;
  readonly toolName?: string;
  readonly input?: unknown;
  readonly permission?: PermissionStatus | "";
  readonly questions?: readonly Question[];
  readonly answers?: ReadonlyMap<string, string>;
  readonly failure?: string;
  readonly messageID?: string;
  readonly rewritable?: boolean;
  readonly attachments?: readonly attachment.Attachment[];
};

// 画面に並べる 1 項目。kind ごとに使うフィールドが決まる。
export class Item {
  readonly kind: ItemKind;
  readonly at: Date;
  readonly role: event.Role | ""; // message
  readonly text: string; // message、error
  readonly from: string; // message の user。"" は利用者
  readonly to: string; // message。user のときは利用者の宛先、ws_msg 由来の assistant のときは送り先
  readonly tools: readonly Tool[]; // work
  readonly requestID: string; // permission、question
  readonly toolName: string; // permission、question
  readonly input: unknown; // permission、question
  readonly permission: PermissionStatus | ""; // permission、question
  readonly questions: readonly Question[]; // question
  readonly answers: ReadonlyMap<string, string>; // question で答えたあと。質問の文 → 答え
  readonly failure: string; // ws_msg 由来の assistant の message が送れなかったときの理由。送れたか、結果がまだなら空
  readonly messageID: string; // message。発言の ID(無ければ空)
  readonly rewritable: boolean; // 利用者が書き直せる発言か
  readonly attachments: readonly attachment.Attachment[]; // message の user。利用者が付けたもの

  constructor(init: ItemInit) {
    this.kind = init.kind;
    // 時刻のゼロ値
    this.at = init.at ?? new Date("0001-01-01T00:00:00Z");
    this.role = init.role ?? "";
    this.text = init.text ?? "";
    this.from = init.from ?? "";
    this.to = init.to ?? "";
    this.tools = init.tools ?? [];
    this.requestID = init.requestID ?? "";
    this.toolName = init.toolName ?? "";
    this.input = init.input ?? null;
    this.permission = init.permission ?? "";
    this.questions = init.questions ?? [];
    this.answers = init.answers ?? new Map();
    this.failure = init.failure ?? "";
    this.messageID = init.messageID ?? "";
    this.rewritable = init.rewritable ?? false;
    this.attachments = init.attachments ?? [];
  }

  // ws_msg で送ろうとした文が送れなかった(アプリが断った、届けられなかった)かを返す。
  failed(): boolean {
    return this.failure !== "";
  }

  // その会話の持ち主が送った側(右に出す側)の発言かを返す。利用者かリードの user の message が当たる。
  isOutgoing(): boolean {
    return (
      isItemMessage(this.kind) &&
      event.isUser(this.role) &&
      (this.from === "" || this.from === event.fromLead || this.from === event.fromLegacyLead)
    );
  }
}

// 記録を画面の項目に組む。
//
// 続く tool_use は 1 つの work にまとめ、tool_result は toolUseID が合う道具に付ける(閉じた work の道具にも付く。合う道具が無ければ捨てる)。
// toolWsMsg の tool_use は、入力が読めれば作業に入れず、送った文の message(assistant)にする。読めなければ作業のまま。
// 対の tool_result がエラー(アプリが断った、届けられなかった)なら、その message に送れなかった理由を failure として付ける。
// message、permission_request、error の項目を挟むと work は切れる。
// permission_request のうち AskUserQuestion として読めるものは question にし、答えたあとは答えも付ける。
// 許可確認の状態は、あとに同じ requestID の permission_resolved があればその結果、
// なければ live(requestID) が true なら pending、それ以外は expired。
// 書き直しで消えたやり取りは出さない。rewritable は書き直せる発言の ID(rewrite.ts の rewritable のキー)。
export function build(
  events: readonly event.Event[],
  live: (requestID: string) => boolean,
  rewritable: ReadonlySet<string> = new Set(),
): readonly Item[] {
  return assemble(current(events), live, rewritable, false);
}

// リードの会話を組む。利用者とリードの会話だけを吹き出しにする。
//
// build との違い: ws_spawn と ws_msg の tool_use は作業の行のまま、相手と本文を付ける。
// エージェントから届いた文は作業の行にし、前後の作業とまとめる。
// 利用者がエージェントに直接書いた文の写し(宛先つきの user の message)は出さない。
// 知らせ(fromApp)は「アプリからの知らせ」の作業の行にする。利用者に向けた知らせ(fromAppToUser)は、build と同じく message のまま出す。
export function buildLead(
  events: readonly event.Event[],
  live: (requestID: string) => boolean,
  rewritable: ReadonlySet<string> = new Set(),
): readonly Item[] {
  return assemble(current(events), live, rewritable, true);
}

// 組んでいる途中の項目。結果と失敗の理由は後の記録で決まるので、書き換えられる形で持つ。
type Draft = Omit<ItemInit, "tools" | "failure"> & { tools: Tool[]; failure: string };

function assemble(
  events: readonly event.Event[],
  live: (requestID: string) => boolean,
  rewritable: ReadonlySet<string>,
  lead: boolean,
): readonly Item[] {
  const items: Draft[] = [];
  let work: Draft[] = []; // いま伸ばせる work。無ければ空、あれば 1 つ
  const notices = new Set<string>(); // 送った書き直しの知らせの ID
  const sent = new Map<string, Draft>(); // ws_msg の toolUseID → その message

  const push = (init: ItemInit): Draft => {
    const draft: Draft = { ...init, tools: [], failure: "" };
    items.push(draft);
    work = [];
    return draft;
  };
  // 行をいま伸ばせる work に足す。無ければ新しい work を作る。
  const appendTool = (at: Date, tool: Tool) => {
    const draft = work[0] ?? push({ kind: itemWork, at });
    draft.tools.push(tool);
    work = [draft];
  };

  events.forEach((ev, i) => {
    const relayed = lead && event.isMessage(ev.kind) && event.isUser(ev.role);
    if (event.isNoticeSent(ev.kind)) {
      notices.add(ev.messageID);
    } else if (event.isMessage(ev.kind) && ev.replyTo.length > 0 && ev.replyTo.every((id) => notices.has(id))) {
      // 書き直しの知らせか、始め直しの要約だけに答えた文。知らせは画面に出ないので、何への返事か分からない
    } else if (event.isToolUse(ev.kind) && lead) {
      const { peer, text } = relayInput(ev);
      appendTool(
        ev.at,
        new Tool({ id: ev.toolUseID, name: ev.toolName, input: ev.input, peer: spawnTitle(ev) || peer, text }),
      );
    } else if (relayed && ev.from === "" && ev.to !== "") {
      // 利用者がエージェントに書いた文の写し。CLI に知らせるためだけのもの
    } else if (relayed && ev.from === event.fromApp) {
      appendTool(ev.at, new Tool({ id: `handoff:${i}`, name: toolHandoff, done: true, text: ev.text }));
    } else if (relayed && ev.from !== "" && ev.from !== event.fromAppToUser) {
      appendTool(
        ev.at,
        new Tool({ id: `received:${i}`, name: toolReceived, done: true, peer: ev.from, text: ev.text }),
      );
    } else if (event.isToolUse(ev.kind)) {
      const msg = wsMsgInput(ev);
      if (msg.ok) {
        const { to, text } = msg.value;
        sent.set(ev.toolUseID, push({ kind: itemMessage, at: ev.at, role: event.roleAssistant, to, text }));
      } else {
        appendTool(ev.at, new Tool({ id: ev.toolUseID, name: ev.toolName, input: ev.input }));
      }
    } else if (event.isToolResult(ev.kind)) {
      const msg = sent.get(ev.toolUseID);
      if (msg === undefined) {
        // 閉じた work の道具にも付けるため、後ろから全部の work を探す。work の切れ目は変えない。
        attachResult(items, ev);
      } else if (ev.isError) {
        msg.failure = failureReason(ev.output);
      }
    } else if (event.isMessage(ev.kind)) {
      push({
        kind: itemMessage,
        at: ev.at,
        role: ev.role,
        text: ev.text,
        from: ev.from,
        to: ev.to,
        messageID: ev.messageID,
        rewritable: rewritable.has(ev.messageID),
        attachments: ev.attachments,
      });
    } else if (event.isPermission(ev.kind)) {
      const { status, answers } = resolution(ev.requestID, events.slice(i + 1), live);
      const request = {
        at: ev.at,
        requestID: ev.requestID,
        toolName: ev.toolName,
        input: ev.input,
        permission: status,
      };
      // AskUserQuestion として読めるものは質問にする。読めなければ普通の許可確認のまま
      const qs = parseQuestions(ev.toolName, ev.input);
      push(
        qs.ok ? { ...request, kind: itemQuestion, questions: qs.value, answers } : { ...request, kind: itemPermission },
      );
    } else if (event.isCompacted(ev.kind)) {
      push({ kind: itemCompacted, at: ev.at });
    } else if (event.isCleared(ev.kind)) {
      push({ kind: itemCleared, at: ev.at });
    } else if (event.isError(ev.kind) || (event.isTurnEnd(ev.kind) && ev.isError)) {
      push({ kind: itemError, at: ev.at, text: ev.text });
    }
  });
  return items.map((draft) => new Item(draft));
}

// ws_spawn と ws_msg の tool_use から、相手と本文を読む。ほかの道具か、読めなければ空。
export function relayInput(ev: event.Event): { readonly peer: string; readonly text: string } {
  const none = { peer: "", text: "" };
  if (ev.toolName !== toolWsSpawn && ev.toolName !== toolWsMsg) return none;
  const input = readObject(ev.input);
  if (!input.ok) return none;
  const repo = readString(input.value["repo"]);
  const instruction = readString(input.value["instruction"]);
  const to = readString(input.value["to"]);
  const text = readString(input.value["text"]);
  if (!repo.ok || !instruction.ok || !to.ok || !text.ok) return none;
  return ev.toolName === toolWsSpawn
    ? { peer: repo.value, text: instruction.value }
    : { peer: to.value, text: text.value };
}

// ws_spawn の tool_use から、作るエージェントの表示名を読む。ほかの道具か、無ければ(前の版の記録)空。
function spawnTitle(ev: event.Event): string {
  if (ev.toolName !== toolWsSpawn) return "";
  const input = readObject(ev.input);
  if (!input.ok) return "";
  const title = readString(input.value["title"]);
  return title.ok ? title.value : "";
}

// ws_msg の tool_use から宛先と本文を読む。別の道具、壊れた入力、to か text が空のときは ok が false。
function wsMsgInput(ev: event.Event): Maybe<{ readonly to: string; readonly text: string }> {
  if (ev.toolName !== toolWsMsg) return { ok: false };
  const input = readObject(ev.input);
  if (!input.ok) return { ok: false };
  const to = readString(input.value["to"]);
  const text = readString(input.value["text"]);
  if (!to.ok || !text.ok || to.value === "" || text.value === "") return { ok: false };
  return { ok: true, value: { to: to.value, text: text.value } };
}

// 送れなかった ws_msg の理由。道具の出力が空でも、送れなかったことは分かるようにする。
function failureReason(output: string): string {
  return output === "" ? "理由は不明です" : output;
}

// 許可確認の状態を、後続の記録と live から決める。質問に答えていれば、その答えも返す。
function resolution(
  requestID: string,
  later: readonly event.Event[],
  live: (requestID: string) => boolean,
): { readonly status: PermissionStatus; readonly answers: ReadonlyMap<string, string> } {
  const none: ReadonlyMap<string, string> = new Map();
  for (const ev of later) {
    if (!event.isPermissionResolved(ev.kind) || ev.requestID !== requestID) continue;
    if (event.isAllow(ev.outcome)) return { status: permissionAllowed, answers: ev.answers };
    if (event.isDeny(ev.outcome)) return { status: permissionDenied, answers: none };
    return { status: permissionExpired, answers: none };
  }
  return { status: live(requestID) ? permissionPending : permissionExpired, answers: none };
}

// tool_result を、toolUseID が合う道具に付けて done にする。合う道具が無ければ何もしない。
function attachResult(items: readonly Draft[], ev: event.Event): void {
  for (const draft of items.toReversed()) {
    const j = draft.tools.findIndex((t) => t.id === ev.toolUseID);
    const tool = draft.tools[j];
    if (tool !== undefined) {
      draft.tools[j] = new Tool({ ...tool, output: ev.output, isError: ev.isError, done: true });
      return;
    }
  }
}
