// Agent SDK のメッセージと許可確認を、時系列の記録に写す。
// 行の読み書きと initialize は SDK がするので、ここは SDK が読んだ object から記録を作る純粋な関数だけを置く。
// SDK の型は信じきらず、項目ごとに型を確かめて読む。型が違う・無い項目は読み飛ばし、投げない。
import type {
  ModelInfo,
  SDKControlGetContextUsageResponse,
  SDKControlGetUsageResponse,
  SDKMessage,
  SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import * as command from "../../../domain/command/command";
import * as model from "../../../domain/model/model";
import * as timeline from "../../../domain/timeline/timeline";
import * as usage from "../../../domain/usage/usage";

// --resume で渡したセッションの記録が無いこと(Claude Code は古い記録を消す)。
const resumeNotFound = "resume_target_not_found";
// resumeSessionAt で渡した戻り先の記録が無いこと。理由の項目は無く、errors の文で分かる。
const resumePointNotFound = "No message found with message.uuid of";

type Obj = Readonly<Record<string, unknown>>;

// v が JSON のオブジェクト(配列と null を除く)なら返す。
export function asObject(v: unknown): Obj | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : undefined;
}

// 文字列でなければ空。
export function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function bool(v: unknown): boolean {
  return typeof v === "boolean" ? v : false;
}

// 配列でなければ空。
export function arr(v: unknown): readonly unknown[] {
  return Array.isArray(v) ? v : [];
}

// eventsOf は SDK のメッセージ 1 つを記録に直す。対応しないメッセージは空を返す。
// 知らない種類や、項目の型が想定と違うメッセージは、投げずに読み飛ばす。
export function eventsOf(msg: SDKMessage): timeline.Event[] {
  const m = asObject(msg);
  if (m === undefined) return [];
  const type = m["type"];
  const subtype = m["subtype"] ?? "";
  // 種類を決める 2 つの項目が文字列でなければ読まない
  if (typeof type !== "string" || typeof subtype !== "string") return [];
  const at = new Date();
  switch (type) {
    case "system":
      if (subtype === "init") return [{ kind: "session", at, sessionID: str(m["session_id"]) }];
      // /compact でも自動でも、圧縮できたときだけ届く。SDK の型には無いが、サブエージェントのものなら数えない
      if (subtype === "compact_boundary" && str(m["parent_tool_use_id"]) === "") return [{ kind: "compacted", at }];
      return [];
    // 新しいセッション ID は、続く init で届く
    case "conversation_reset":
      return [{ kind: "cleared", at }];
    case "assistant":
      return assistantEvents(m["message"], at, pointID(m));
    case "user":
      return toolResultEvents(m["message"], at, pointID(m));
    case "result": {
      const errors = arr(m["errors"]).map(str);
      if (str(m["startup_failure_reason"]) === resumeNotFound || errors.some((e) => e.includes(resumePointNotFound)))
        return [{ kind: "session_lost", at }];
      const isError = bool(m["is_error"]);
      let text = str(m["result"]);
      if (text === "" && isError) text = errors.join("\n");
      return [{ kind: "turn_end", at, sessionID: str(m["session_id"]) || undefined, isError, text }];
    }
  }
  return [];
}

// ReplyTracker は eventsOf に、応答がどの発言まで読んだものかを足す。1 つのプロセスのメッセージを順に渡す。
// claude は、ターンの最初の応答(記録にならない thinking のこともある)に、そのターンが読んだ発言の uuid を付ける。
// 同じターンでも道具の結果のあとは、溜まっていた発言を読み足していることがあり、それは応答からは分からないので、付けない。
// recordIDs は claude に渡した ID → 記録での発言の ID。送り直した発言は 2 つが違うので、記録の ID に直す。無ければそのまま残す。
export class ReplyTracker {
  private readTo: readonly string[] = [];
  private readonly recordIDs: ReadonlyMap<string, string>;

  constructor(recordIDs: ReadonlyMap<string, string> = new Map()) {
    this.recordIDs = recordIDs;
  }

  eventsOf(msg: SDKMessage): timeline.Event[] {
    const evs = eventsOf(msg);
    const m = asObject(msg);
    // サブエージェントのメッセージは、本筋のターンと関わらない
    if (m === undefined || str(m["parent_tool_use_id"]) !== "") return evs;
    if (m["type"] !== "assistant") {
      if (m["type"] === "user" || m["type"] === "result" || m["subtype"] === "init") this.readTo = [];
      return evs;
    }
    const all = arr(m["user_message_uuids"]);
    const one = str(m["user_message_uuid"]);
    if (all.length > 0) this.readTo = all.every((id) => str(id) !== "") ? all.map(str) : [];
    else if (one !== "") this.readTo = [one];
    // API のエラーは応答の形で届くが、答えではない
    if (str(m["error"]) !== "" || this.readTo.length === 0) return evs;
    const replyTo = this.readTo.map((id) => this.recordIDs.get(id) ?? id);
    return evs.map((ev) => (ev.kind === "message" || ev.kind === "tool_use" ? { ...ev, replyTo } : ev));
  }
}

// pointID は記録に残す uuid(再開の戻り先になる)。サブエージェントのメッセージは会話の本筋に無く、戻り先にできないので undefined。
function pointID(m: Obj): string | undefined {
  return str(m["parent_tool_use_id"]) === "" ? str(m["uuid"]) || undefined : undefined;
}

// contentBlocks は message.content が配列のときだけ、オブジェクトの要素を返す(利用者の発言は文字列で来る)。
export function contentBlocks(message: unknown): Obj[] {
  const blocks: Obj[] = [];
  for (const b of arr(asObject(message)?.["content"])) {
    const o = asObject(b);
    if (o !== undefined) blocks.push(o);
  }
  return blocks;
}

function assistantEvents(message: unknown, at: Date, messageID: string | undefined): timeline.Event[] {
  // サブエージェントのもの(messageID が無い)は、本筋の応答ではないので残さない
  const responseID = messageID === undefined ? undefined : str(asObject(message)?.["id"]) || undefined;
  const evs: timeline.Event[] = [];
  for (const b of contentBlocks(message)) {
    switch (b["type"]) {
      case "text":
        evs.push({
          kind: "message",
          at,
          role: "assistant",
          text: str(b["text"]),
          messageID,
          responseID,
        });
        break;
      case "tool_use":
        evs.push({
          kind: "tool_use",
          at,
          toolUseID: str(b["id"]),
          toolName: str(b["name"]),
          input: b["input"],
          messageID,
          responseID,
        });
        break;
    }
  }
  return evs;
}

function toolResultEvents(message: unknown, at: Date, messageID: string | undefined): timeline.Event[] {
  const evs: timeline.Event[] = [];
  for (const b of contentBlocks(message)) {
    if (b["type"] !== "tool_result") continue;
    evs.push({
      kind: "tool_result",
      at,
      toolUseID: str(b["tool_use_id"]),
      output: resultText(b["content"]),
      isError: bool(b["is_error"]),
      messageID,
    });
  }
  return evs;
}

// resultText は tool_result の content(文字列、または text ブロックの配列)を 1 つの文字列にする。
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  let out = "";
  for (const p of arr(content)) {
    const o = asObject(p);
    if (o?.["type"] === "text") out += str(o["text"]);
  }
  return out;
}

// permissionRequest は canUseTool の呼び出しを許可確認の記録にする。
// AskUserQuestion もこれで届く。入力は質問の形のまま(答えの組み立ては domain が行う)。
// 引数の 3 つめは canUseTool の options をそのまま渡せる。記録に使うのは requestId だけ(toolUseID は記録に入れない)。
export function permissionRequest(
  toolName: string,
  input: unknown,
  options: { readonly requestId: string; readonly toolUseID: string },
): timeline.PermissionRequestEvent {
  return {
    kind: "permission_request",
    at: new Date(),
    requestID: options.requestId,
    toolName,
    input,
  };
}

// permissionExpired は CLI が確認を取り下げた(canUseTool の signal が abort された)ことを、無効になった確認の結果にする。
export function permissionExpired(requestId: string): timeline.PermissionResolvedEvent {
  return {
    kind: "permission_resolved",
    at: new Date(),
    requestID: requestId,
    outcome: "expired",
  };
}

// commandsOf は SDK が知らせるコマンドの一覧(supportedCommands など)を、入力欄の候補にする。
// 名前が空か文字列でない項目は捨てる。説明の末尾に付く出どころ(" (user)" など)は、CLI の object に
// descriptionEnding があれば落とす(SDK の型には無いが、SDK は CLI の返事をそのまま渡す)。
export function commandsOf(cmds: readonly SlashCommand[]): command.Command[] {
  const out: command.Command[] = [];
  for (const c of arr(cmds)) {
    const o = asObject(c);
    if (o === undefined) continue;
    const name = str(o["name"]);
    if (name === "") continue;
    let description = str(o["description"]);
    const ending = str(o["descriptionEnding"]);
    if (ending !== "" && description.endsWith(ending)) description = description.slice(0, -ending.length);
    out.push(new command.Command({ name, description, argumentHint: str(o["argumentHint"]) }));
  }
  return out;
}

// modelsOf は SDK が知らせるモデルの一覧を読む。名前が使えない形の項目と、知らないエフォートの段階は捨てる。
// 表示名が無ければ、渡す名前を表示に使う。
export function modelsOf(models: readonly ModelInfo[]): model.Model[] {
  const out: model.Model[] = [];
  for (const m of arr(models)) {
    const o = asObject(m);
    if (o === undefined) continue;
    let id: model.ID;
    try {
      id = model.newID(str(o["value"]));
    } catch {
      continue;
    }
    const levels = o["supportsEffort"] === true ? arr(o["supportedEffortLevels"]) : [];
    out.push(
      new model.Model({
        id,
        name: str(o["displayName"]) || id.toString(),
        efforts: model.efforts.filter((e) => levels.includes(e)),
      }),
    );
  }
  return out;
}

// 有限の数でなければ undefined。
function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

// 枠の長さ(分)。返事には入っていない。
const fiveHourMinutes = 5 * 60;
const weekMinutes = 7 * 24 * 60;

// windowOf は長さが minutes の使用率の枠 1 つを読む。割合が無ければ undefined。戻る時刻が読めなければ、時刻だけを無しにする。
function windowOf(v: unknown, minutes: number): usage.Window | undefined {
  const o = asObject(v);
  const percent = num(o?.["utilization"]);
  if (o === undefined || percent === undefined) return undefined;
  const raw = str(o["resets_at"]);
  const at = new Date(raw);
  const resetsAt: Date | undefined = raw === "" || Number.isNaN(at.getTime()) ? undefined : at;
  return new usage.Window({ minutes, percent, resetsAt });
}

// planOf は get_usage の返事からプランの使用率を読む。プランの上限が使えない(API キーなど)か、
// 5 時間と週の枠が両方とも無ければ undefined。takenAt は問い合わせた時刻。
export function planOf(res: SDKControlGetUsageResponse, takenAt: Date): usage.Plan | undefined {
  const r = asObject(res);
  if (r === undefined || r["rate_limits_available"] !== true) return undefined;
  const limits = asObject(r["rate_limits"]);
  const windows = [
    windowOf(limits?.["five_hour"], fiveHourMinutes),
    windowOf(limits?.["seven_day"], weekMinutes),
  ].filter((w) => w !== undefined);
  if (windows.length === 0) return undefined;
  return new usage.Plan({ windows, takenAt });
}

// contextOf は get_context_usage の返事からコンテキストの使用率を読む。割合・トークン数・上限のどれかが無ければ undefined。
// 割合は 100 を超えることがある(切り詰めない)。上限は自動圧縮の枠(rawMaxTokens)。
export function contextOf(res: SDKControlGetContextUsageResponse): usage.Context | undefined {
  const r = asObject(res);
  const percent = num(r?.["percentage"]);
  const tokens = num(r?.["totalTokens"]);
  const maxTokens = num(r?.["rawMaxTokens"]);
  if (percent === undefined || tokens === undefined || maxTokens === undefined) return undefined;
  return new usage.Context({ percent, tokens, maxTokens });
}

// appliedOf は get_settings の返事の applied から、実際に使われるモデルとエフォートを読む。モデルが無ければ undefined。
// 表示名は models から引く(1M の印 [1m] は外して比べる)。無ければモデルの ID をそのまま使う。
// default の行の表示名はモデルの名前でないので使わない。effort は、対応しないモデルでは null で届く。
export function appliedOf(res: unknown, models: readonly ModelInfo[]): model.Applied | undefined {
  const applied = asObject(asObject(res)?.["applied"]);
  const id = str(applied?.["model"]);
  if (id === "") return undefined;
  const bare = (v: unknown) => str(v).replace(/\[1m\]$/, "");
  const row = arr(models)
    .map(asObject)
    .find((o) => o?.["value"] !== "default" && [bare(o?.["resolvedModel"]), bare(o?.["value"])].includes(bare(id)));
  const effort = model.efforts.find((e) => e === applied?.["effort"]) ?? "";
  return { name: str(row?.["displayName"]) || id, effort };
}
