// claude CLI が出す記録(Event)。
import * as attachment from "../attachment/attachment";
import { quote, ValidationError } from "../errors";
import { askText } from "./ask";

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

export function parseKind(raw: string): Kind {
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

// 前のセッションの記録が消えていて新しく始めたときに、会話に残すアプリからの知らせの本文。
export const sessionRestarted =
  "前の会話の記録が Claude Code から消えていたので、これまでのやり取りの要約を渡して、新しい会話で続けます。";

// メッセージの話し手。message でない記録では空。
export type Role = "user" | "assistant";

export function parseRole(raw: string): Role {
  switch (raw) {
    case "user":
    case "assistant":
      return raw;
  }
  throw new ValidationError(`記録の話し手 ${quote(raw)} が正しくありません`);
}

// 許可確認の結果。permission_resolved でない記録では空。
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

// Event の組み立てに使う値。kind のほかは、書かなければゼロ値になる。
export type EventInit = {
  readonly kind: Kind;
  readonly at?: Date;
  readonly role?: Role | "";
  readonly text?: string;
  readonly from?: string;
  readonly to?: string;
  readonly sessionID?: string;
  readonly toolUseID?: string;
  readonly toolName?: string;
  readonly input?: unknown;
  readonly output?: string;
  readonly isError?: boolean;
  readonly requestID?: string;
  readonly outcome?: Outcome | "";
  readonly answers?: ReadonlyMap<string, string>;
  readonly messageID?: string;
  readonly responseID?: string;
  readonly resumeAt?: string;
  readonly replyTo?: readonly string[];
  readonly attachments?: readonly attachment.Attachment[];
};

// 時刻のゼロ値。
const zeroTime = "0001-01-01T00:00:00Z";

// claude CLI の出力から起こした 1 件の記録。中身は CLI の都合で決まるので生の値のまま持つ。
export class Event {
  readonly kind: Kind;
  readonly at: Date;
  readonly role: Role | ""; // message のとき
  readonly text: string; // message、turn_end、error
  readonly from: string; // message の user。"" は利用者、それ以外は lead(古い記録では orchestrator)かエージェントの名前
  readonly to: string; // message の user。利用者がエージェントに書いたことをリードに知らせるときの宛先
  readonly sessionID: string; // session、turn_end
  readonly toolUseID: string; // tool_use、tool_result
  readonly toolName: string; // tool_use、permission_request
  readonly input: unknown; // tool_use、permission_request。無ければ null
  readonly output: string; // tool_result
  readonly isError: boolean; // tool_result、turn_end
  readonly requestID: string; // permission_request、permission_resolved
  readonly outcome: Outcome | ""; // permission_resolved
  readonly answers: ReadonlyMap<string, string>; // permission_resolved で質問に答えたとき。質問の文 → 答え
  // 利用者の発言と、ほかの相手から届いた文ではアプリが付けた ID、エージェントの応答・tool_use・tool_result では SDK の uuid、rewrite では書き直した発言の ID、
  // notice_sent と、アプリからの会話に出ない知らせでは、知らせの ID。
  // 無ければ空(サブエージェントのものと、ID を残す前の記録)
  readonly messageID: string;
  // エージェントの応答と tool_use で、どの応答の一部か(API の応答の ID)。1 つの応答は、文や道具ごとに分かれて届く。
  // 無ければ空(サブエージェントのものと、ID を残す前の記録)
  readonly responseID: string;
  readonly resumeAt: string; // rewrite の戻り先(エージェントの記録の messageID)。空なら新しいセッション
  // エージェントの応答と tool_use で、そのターンがそこまでに読んだと分かっている発言の ID の全部。分からなければ空。
  // 記録にある発言なら、その messageID(送り直しで claude に別の ID を渡していても)
  readonly replyTo: readonly string[];
  readonly attachments: readonly attachment.Attachment[]; // message の user。利用者が付けたもの

  constructor(init: EventInit) {
    this.kind = init.kind;
    this.at = init.at ?? new Date(zeroTime);
    this.role = init.role ?? "";
    this.text = init.text ?? "";
    this.from = init.from ?? "";
    this.to = init.to ?? "";
    this.sessionID = init.sessionID ?? "";
    this.toolUseID = init.toolUseID ?? "";
    this.toolName = init.toolName ?? "";
    this.input = init.input ?? null;
    this.output = init.output ?? "";
    this.isError = init.isError ?? false;
    this.requestID = init.requestID ?? "";
    this.outcome = init.outcome ?? "";
    this.answers = init.answers ?? new Map();
    this.messageID = init.messageID ?? "";
    this.responseID = init.responseID ?? "";
    this.resumeAt = init.resumeAt ?? "";
    this.replyTo = init.replyTo ?? [];
    this.attachments = init.attachments ?? [];
  }

  // この記録と o が同じメッセージの記録か。溜め置きと時系列に入れた、同じ文を見分ける。
  sameMessage(o: Event): boolean {
    return (
      this.kind === "message" &&
      o.kind === "message" &&
      this.at.getTime() === o.at.getTime() &&
      this.role === o.role &&
      this.from === o.from &&
      this.to === o.to &&
      this.text === o.text &&
      this.messageID === o.messageID
    );
  }

  // 本文に、添付の名前とコピーのパスの一覧を足した文。添付が無ければ本文のまま。
  body(): string {
    return attachment.withPaths(this.text, this.attachments);
  }

  // CLI に流す文。本文は body()。アプリからなら「［tsumugi アプリより］」、送り手がいれば「［<from> より］」、
  // 宛先があれば「［利用者 → <to>］」を本文の前に付ける。
  prompt(): string {
    if (this.from === fromApp) return "［tsumugi アプリより］" + this.body();
    if (this.from !== "") return "［" + this.from + " より］" + this.body();
    if (this.to !== "") return "［利用者 → " + this.to + "］" + this.body();
    return this.body();
  }

  // 許可確認の記録を、通知に出す 1 文にする。
  askText(): string {
    return askText(this.toolName, this.input);
  }
}
