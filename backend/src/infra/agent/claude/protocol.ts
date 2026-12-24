// Agent SDK のメッセージと許可確認を、時系列の記録に写す(Go の internal/infra/claude/protocol.go の ParseLine と ParseInitialize に当たる)。
// 行の読み書きと initialize は SDK がするので、ここは SDK が読んだ object から記録を作る純粋な関数だけを置く。
// SDK の型は信じきらず、項目ごとに型を確かめて読む。型が違う・無い項目は読み飛ばし、投げない(Go の ParseLine と同じ)。
import type { SDKMessage, SlashCommand } from "@anthropic-ai/claude-agent-sdk";
import * as command from "../../../domain/command/command";
import * as timeline from "../../../domain/timeline/timeline";

// --resume で渡したセッションの記録が無いこと(Claude Code は古い記録を消す)。
const resumeNotFound = "resume_target_not_found";

type Obj = Readonly<Record<string, unknown>>;

// v が JSON のオブジェクト(配列と null を除く)なら返す。
function asObject(v: unknown): Obj | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : undefined;
}

// 文字列でなければ空(Go の json.Unmarshal が型の違う項目を飛ばしてゼロ値のままにするのと同じ)。
function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function bool(v: unknown): boolean {
  return typeof v === "boolean" ? v : false;
}

// 配列でなければ空。
function arr(v: unknown): readonly unknown[] {
  return Array.isArray(v) ? v : [];
}

// eventsOf は SDK のメッセージ 1 つを記録に直す。対応しないメッセージは空を返す。
// 知らない種類や、項目の型が想定と違うメッセージは、投げずに読み飛ばす。
export function eventsOf(msg: SDKMessage): timeline.Event[] {
  const m = asObject(msg);
  if (m === undefined) return [];
  const type = m["type"];
  const subtype = m["subtype"] ?? "";
  // Go の head と同じく、種類を決める 2 つの項目が文字列でなければ読まない
  if (typeof type !== "string" || typeof subtype !== "string") return [];
  const at = new Date();
  switch (type) {
    case "system":
      if (subtype === "init") return [new timeline.Event({ kind: timeline.kindSession, at, sessionID: str(m["session_id"]) })];
      return [];
    case "assistant":
      return assistantEvents(m["message"], at);
    case "user":
      return toolResultEvents(m["message"], at);
    case "result": {
      if (str(m["startup_failure_reason"]) === resumeNotFound) return [new timeline.Event({ kind: timeline.kindSessionLost, at })];
      const isError = bool(m["is_error"]);
      let text = str(m["result"]);
      if (text === "" && isError) text = arr(m["errors"]).map(str).join("\n");
      return [new timeline.Event({ kind: timeline.kindTurnEnd, at, sessionID: str(m["session_id"]), isError, text })];
    }
  }
  return [];
}

// contentBlocks は message.content が配列のときだけ、オブジェクトの要素を返す(利用者の発言は文字列で来る)。
function contentBlocks(message: unknown): Obj[] {
  const blocks: Obj[] = [];
  for (const b of arr(asObject(message)?.["content"])) {
    const o = asObject(b);
    if (o !== undefined) blocks.push(o);
  }
  return blocks;
}

function assistantEvents(message: unknown, at: Date): timeline.Event[] {
  const evs: timeline.Event[] = [];
  for (const b of contentBlocks(message)) {
    switch (b["type"]) {
      case "text":
        evs.push(new timeline.Event({ kind: timeline.kindMessage, at, role: timeline.roleAssistant, text: str(b["text"]) }));
        break;
      case "tool_use":
        evs.push(
          new timeline.Event({ kind: timeline.kindToolUse, at, toolUseID: str(b["id"]), toolName: str(b["name"]), input: b["input"] }),
        );
        break;
    }
  }
  return evs;
}

function toolResultEvents(message: unknown, at: Date): timeline.Event[] {
  const evs: timeline.Event[] = [];
  for (const b of contentBlocks(message)) {
    if (b["type"] !== "tool_result") continue;
    evs.push(
      new timeline.Event({
        kind: timeline.kindToolResult,
        at,
        toolUseID: str(b["tool_use_id"]),
        output: resultText(b["content"]),
        isError: bool(b["is_error"]),
      }),
    );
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

// permissionRequest は canUseTool の呼び出しを許可確認の記録にする(Go の control_request の can_use_tool の行)。
// AskUserQuestion もこれで届く。入力は質問の形のまま(答えの組み立ては domain が行う)。
// 引数の 3 つめは canUseTool の options をそのまま渡せる。記録に使うのは requestId だけ(Go と同じく toolUseID は記録に入れない)。
export function permissionRequest(
  toolName: string,
  input: unknown,
  options: { readonly requestId: string; readonly toolUseID: string },
): timeline.Event {
  return new timeline.Event({ kind: timeline.kindPermission, at: new Date(), requestID: options.requestId, toolName, input });
}

// permissionExpired は CLI が確認を取り下げた(canUseTool の signal が abort された)ことを、無効になった確認の結果にする
// (Go の control_cancel_request の行)。
export function permissionExpired(requestId: string): timeline.Event {
  return new timeline.Event({
    kind: timeline.kindPermissionResolved,
    at: new Date(),
    requestID: requestId,
    outcome: timeline.outcomeExpired,
  });
}

// commandsOf は SDK が知らせるコマンドの一覧(supportedCommands など)を、入力欄の候補にする(Go の ParseInitialize)。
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
