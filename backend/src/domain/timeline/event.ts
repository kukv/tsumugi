// claude CLI が出す記録(Event)。
import * as attachment from "../attachment/attachment";
import { quote, ValidationError } from "../errors";
import * as model from "../model/model";

// 記録の種類。
export type Kind =
  | "session"
  | "message"
  | "tool_use"
  | "tool_result"
  | "permission_request"
  | "permission_resolved"
  | "turn_end"
  | "error"
  // 利用者が発言を書き直したこと。その発言からこの記録までのやり取りは取り消された(rewrite.ts)。
  | "rewrite"
  // 会話に出ない知らせ(書き直しの知らせと、始め直しの要約)をエージェントに送ったこと。messageID は知らせの ID。知らせだけに答えた文を画面から外すために残す。
  | "notice_sent"
  // claude が会話を圧縮したこと(/compact と自動の両方)。これより前の記録には戻れない(rewrite.ts)。
  | "compacted"
  // 会話がクリアされたこと(/clear)。これより前のやり取りを、エージェントは覚えていない。
  | "cleared"
  // 再開しようとしたセッションの記録が CLI に残っていなかったこと。session.Manager への合図で、保存しない
  // (parseKind は受け付けない)。
  | "session_lost";

export function parseKind(raw: string): Exclude<Kind, "session_lost"> {
  switch (raw) {
    case "session":
    case "message":
    case "tool_use":
    case "tool_result":
    case "permission_request":
    case "permission_resolved":
    case "turn_end":
    case "error":
    case "rewrite":
    case "notice_sent":
    case "compacted":
    case "cleared":
      return raw;
  }
  throw new ValidationError(`記録の種類 ${quote(raw)} が正しくありません`);
}

// リードの名前(記録の送り手として使う)。
// agent は timeline を import するので、文字列の定数をここに置き、agent の leadName と legacyLeadName が使う。
export const fromLead = "lead";
// リードの前の名前。古い記録の送り手と、この名前への宛先もリードとして扱う。
export const fromLegacyLead = "orchestrator";

// アプリ自身が送った文の送り手(昇格の引き継ぎなど)。
// `@` はエージェント名に使えない文字なので、同じ名前のエージェントとぶつからない。
export const fromApp = "@tsumugi";

// アプリが利用者に向けて会話に残す知らせの送り手。fromApp と違い、CLI には流さず、リードの会話でもたたまない。
export const fromAppToUser = "@tsumugi:user";

// 自動で選んだ AI の知らせ。ID を付けて、始め直しの知らせ(ID が無い)と見分ける。
// 始め直しの知らせは会話の記憶が入れ替わった印なので、取り違えると発言の書き直しの判定が狂う(rewrite.ts の isRestart)。
export function autoNotice(at: Date, messageID: string, text: string): MessageEvent {
  return { kind: "message", at, role: "user", from: fromAppToUser, messageID, text };
}

// 前のセッションの記録が消えていて新しく始めたときに、会話に残すアプリからの知らせの本文。
export function sessionRestarted(ai: model.AI): string {
  return `前の会話の記録が ${model.cliName(ai)} から消えていたので、これまでのやり取りの要約を渡して、新しい会話で続けます。`;
}

// メッセージの話し手。
export type Role = "user" | "assistant";

export function parseRole(raw: string): Role {
  switch (raw) {
    case "user":
    case "assistant":
      return raw;
  }
  throw new ValidationError(`記録の話し手 ${quote(raw)} が正しくありません`);
}

// 許可確認の結果。
export type Outcome = "allow" | "deny" | "expired";

export function parseOutcome(raw: string): Outcome {
  switch (raw) {
    case "allow":
    case "deny":
    case "expired":
      return raw;
  }
  throw new ValidationError(`許可確認の結果 ${quote(raw)} が正しくありません`);
}

// claude CLI の出力から起こした 1 件の記録。中身は CLI の都合で決まるので生の値のまま持つ。
// 省ける項目は、無ければ書かない("" や空の replyTo を入れない)。
export type Event =
  | SessionEvent
  | MessageEvent
  | ToolUseEvent
  | ToolResultEvent
  | PermissionRequestEvent
  | PermissionResolvedEvent
  | TurnEndEvent
  | ErrorEvent
  | RewriteEvent
  | NoticeSentEvent
  | MarkEvent;

export type SessionEvent = {
  readonly kind: "session";
  readonly at: Date;
  readonly sessionID: string;
};

export type MessageEvent = {
  readonly kind: "message";
  readonly at: Date;
  // 話し手の無い古い記録は undefined。利用者の発言とも応答ともみなさず、書き直しの対象にもしない。
  readonly role: Role | undefined;
  readonly text: string;
  readonly from?: string; // user の送り手。無ければ利用者、あれば lead(古い記録では orchestrator)かエージェントの名前
  readonly to?: string; // user の宛先。利用者がエージェントに書いたことをリードに知らせるとき
  // 利用者の発言と、ほかの相手から届いた文ではアプリが付けた ID、エージェントの応答では SDK の uuid、
  // アプリからの会話に出ない知らせでは知らせの ID。サブエージェントのものと、ID を残す前の記録には無い。
  readonly messageID?: string;
  readonly responseID?: string; // エージェントの応答。ToolUseEvent と同じ
  readonly replyTo?: readonly string[]; // エージェントの応答。ToolUseEvent と同じ
  readonly attachments?: readonly attachment.Attachment[]; // user。利用者が付けたもの
  // user。つないだ別の PC から届いた文の、送った PC の名前。利用者の発言として扱うので、from には入れない。
  // リードへの写しにも付き、手元の利用者の写しと見分ける
  readonly via?: string;
};

export type ToolUseEvent = {
  readonly kind: "tool_use";
  readonly at: Date;
  readonly toolUseID: string;
  readonly toolName: string;
  readonly input: unknown;
  readonly messageID?: string; // SDK の uuid。サブエージェントのものと、ID を残す前の記録には無い
  // どの応答の一部か(API の応答の ID)。1 つの応答は、文や道具ごとに分かれて届く。
  // サブエージェントのものと、ID を残す前の記録には無い
  readonly responseID?: string;
  // そのターンがそこまでに読んだと分かっている発言の ID の全部。分からなければ無い。
  // 記録にある発言なら、その messageID(送り直しで claude に別の ID を渡していても)
  readonly replyTo?: readonly string[];
};

export type ToolResultEvent = {
  readonly kind: "tool_result";
  readonly at: Date;
  readonly toolUseID: string;
  readonly output: string;
  readonly isError: boolean;
  readonly messageID?: string; // SDK の uuid。サブエージェントのものと、ID を残す前の記録には無い
};

export type PermissionRequestEvent = {
  readonly kind: "permission_request";
  readonly at: Date;
  readonly requestID: string;
  readonly toolName: string;
  readonly input: unknown;
};

export type PermissionResolvedEvent = {
  readonly kind: "permission_resolved";
  readonly at: Date;
  readonly requestID: string;
  readonly outcome: Outcome | undefined; // 結果の無い記録は、無効になったとみなす
  readonly answers?: ReadonlyMap<string, string>; // 質問に答えたとき。質問の文 → 答え
};

export type TurnEndEvent = {
  readonly kind: "turn_end";
  readonly at: Date;
  readonly sessionID?: string;
  readonly text: string;
  readonly isError: boolean;
};

export type ErrorEvent = {
  readonly kind: "error";
  readonly at: Date;
  readonly text: string;
};

export type RewriteEvent = {
  readonly kind: "rewrite";
  readonly at: Date;
  readonly messageID: string; // 書き直した発言の ID
  readonly resumeAt?: string; // 戻り先(エージェントの記録の messageID)。無ければ新しいセッション
};

export type NoticeSentEvent = {
  readonly kind: "notice_sent";
  readonly at: Date;
  readonly messageID: string; // 知らせの ID
};

// 起きたことだけを残す記録。
export type MarkEvent = {
  readonly kind: "compacted" | "cleared" | "session_lost";
  readonly at: Date;
};

// a と b が同じメッセージの記録か。溜め置きと時系列に入れた、同じ文を見分ける。
export function sameMessage(a: Event, b: Event): boolean {
  return (
    a.kind === "message" &&
    b.kind === "message" &&
    a.at.getTime() === b.at.getTime() &&
    a.role === b.role &&
    a.from === b.from &&
    a.to === b.to &&
    a.text === b.text &&
    a.messageID === b.messageID
  );
}

// 本文に、添付の名前とコピーのパスの一覧を足した文。添付が無ければ本文のまま。
export function body(ev: MessageEvent): string {
  return attachment.withPaths(ev.text, ev.attachments ?? []);
}

// CLI に流す文。本文は body()。アプリからなら「［tsumugi アプリより］」、送り手がいれば「［<from> より］」、
// 宛先があれば「［<copyHead>］」を本文の前に付ける。
export function prompt(ev: MessageEvent): string {
  if (ev.from === fromApp) return "［tsumugi アプリより］" + body(ev);
  if (ev.from !== undefined) return "［" + ev.from + " より］" + body(ev);
  if (ev.to !== undefined) return "［" + copyHead(ev) + "］" + body(ev);
  return body(ev);
}

// 利用者が宛先に書いた文の、写しの見出し。送った PC の名前は相手が決める文字なので、入れない。
export function copyHead(ev: MessageEvent): string {
  return (ev.via === undefined ? "利用者 → " : "別の PC の利用者 → ") + ev.to;
}
