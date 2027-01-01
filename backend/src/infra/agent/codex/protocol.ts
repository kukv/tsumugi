// codex app-server の知らせと要求を、時系列の記録に写す。
// gpt-6 系のモデルは道具を JavaScript(exec)から呼ぶが、中で呼んだ道具がそのまま届き、形は道具をじかに呼ぶモデルと同じ
// (違うのは ID の付き方だけ。exec そのものは届かない)。
import { randomUUID } from "node:crypto";
import type * as model from "../../../domain/model/model";
import * as models from "../../../domain/model/model";
import * as timeline from "../../../domain/timeline/timeline";
import * as usage from "../../../domain/usage/usage";
import type { Denied } from "./guard";
import { arr, num, type Obj, obj, str } from "./json";
import { patchPaths } from "./patch";
import { unwrapCommand } from "./shell";
import { recordName } from "./tools";

// 利用者に質問する道具の、記録での名前(domain/timeline の question.ts が質問として読む)。
const askTool = "AskUserQuestion";

// pointID は記録に残す ID。書き直しの戻り先になる(thread.ts がターンの ID を取り出す)。
export function pointID(turnID: string, itemID: string): string {
  return `${turnID}:${itemID}`;
}

// 1 つの作業(item)の、道具としての名前と入力。道具でなければ undefined。
function toolOf(item: Obj): { readonly name: string; readonly input: unknown } | undefined {
  switch (item["type"]) {
    case "commandExecution":
      return { name: "Bash", input: { command: commandOf(item["command"]) } };
    case "fileChange":
      return { name: "apply_patch", input: patchInput(item) };
    case "dynamicToolCall":
      return { name: recordName(str(item["tool"])), input: item["arguments"] };
    case "mcpToolCall":
      return { name: `mcp__${str(item["server"])}__${str(item["tool"])}`, input: item["arguments"] };
    case "webSearch":
      return { name: "WebSearch", input: { query: str(item["query"]) } };
  }
  return undefined;
}

// isRecorded は、作業が会話の記録(発言、応答、道具)になるか。
export function isRecorded(item: Obj): boolean {
  return item["type"] === "userMessage" || item["type"] === "agentMessage" || toolOf(item) !== undefined;
}

// 先頭の文字列が画面の 1 行になるので、変えたファイルを先に置く。
function patchInput(item: Obj): Obj {
  const changes = arr(item["changes"]).map(obj);
  return { file_path: changes.map((c) => str(c["path"])).join(", "), changes };
}

// deniedTool は断った道具の、記録での名前と入力。パッチは、変えようとしたファイルを先に置く。
function deniedTool({ tool, input }: Denied): { readonly toolName: string; readonly input: Obj } {
  if (tool !== "apply_patch") return { toolName: tool.startsWith("ws_") ? recordName(tool) : tool, input };
  const patch = str(input["command"]);
  return { toolName: tool, input: { file_path: (patchPaths(patch) ?? []).join(", "), patch } };
}

// 道具の結果。
function resultOf(item: Obj): { readonly output: string; readonly isError: boolean } {
  const status = str(item["status"]);
  const isError = status === "failed" || status === "declined";
  switch (item["type"]) {
    case "commandExecution": {
      const code = num(item["exitCode"]);
      const failed = isError || (code !== undefined && code !== 0);
      const output = str(item["aggregatedOutput"]);
      if (output !== "" || !failed) return { output, isError: failed };
      return { output: status === "declined" ? "拒否されました" : `終了コード ${code ?? "不明"}`, isError: true };
    }
    case "dynamicToolCall":
      return { output: textOf(item["contentItems"]), isError: isError || item["success"] === false };
    case "mcpToolCall": {
      const error = str(obj(item["error"])["message"]);
      return { output: error || textOf(obj(item["result"])["content"]), isError: isError || error !== "" };
    }
  }
  return { output: status === "declined" ? "拒否されました" : "", isError };
}

function textOf(content: unknown): string {
  return arr(content)
    .map((c) => str(obj(c)["text"]))
    .join("");
}

// commandOf は、届いたコマンドを記録に残す形に直す。コマンドを読む所は、全部ここを通す。
// Windows では、守りのフックが Git Bash で動かす形に包んでいる。
export function commandOf(raw: unknown): string {
  const command = str(raw);
  return unwrapCommand(command) ?? unwrapShell(command);
}

// unwrapShell は、codex がシェルに渡すために包んだコマンド(/bin/zsh -lc '…')から中身を取り出す。読めなければそのまま。
function unwrapShell(command: string): string {
  const quoted = /^\S*\/(?:zsh|bash|sh) -l?c (.+)$/s.exec(command)?.[1];
  if (quoted === undefined) return command;
  let out = "";
  let rest = quoted;
  while (rest !== "") {
    const m = /^'([^']*)'|^"((?:[^"\\]|\\.)*)"|^([^\s'"\\]+)/s.exec(rest);
    if (m === null) return command;
    out += m[1] ?? m[3] ?? (m[2] ?? "").replaceAll(/\\([\\"$`])/g, "$1");
    rest = rest.slice(m[0].length);
  }
  return out;
}

// Transcript は会話の作業(item)を順に受け取り、記録に直す。
export class Transcript {
  readonly #recordIDs = new Map<string, string>(); // codex に渡した発言の ID → 記録での発言の ID
  readonly #begun = new Set<string>(); // 呼び出しを記録にして、結果がまだの道具
  #turn = "";
  #readTo: string[] = []; // このターンがここまでに読んだ発言の、記録での ID

  // sent は発言に付けた ID と、記録での ID の対応を覚える。
  sent(clientID: string, recordID: string): void {
    this.#recordIDs.set(clientID, recordID);
  }

  started(turnID: string, item: Obj): timeline.Event[] {
    // 検索の語は、終わったときに分かる
    return item["type"] === "webSearch" ? [] : this.#toolUse(turnID, item);
  }

  completed(turnID: string, item: Obj): timeline.Event[] {
    const at = new Date();
    const id = str(item["id"]);
    switch (item["type"]) {
      case "userMessage": {
        this.#enter(turnID);
        const clientID = str(item["clientId"]);
        if (clientID !== "") this.#readTo.push(this.#recordIDs.get(clientID) ?? clientID);
        return [];
      }
      case "agentMessage":
        return [
          {
            kind: "message",
            at,
            role: "assistant",
            text: str(item["text"]),
            messageID: pointID(turnID, id),
            ...this.#replyTo(turnID),
          },
        ];
      // 古い形の知らせ(thread/compacted)は、これと二重になるので読まない
      case "contextCompaction":
        return [{ kind: "compacted", at }];
    }
    if (toolOf(item) === undefined) return [];
    // 始まりが届かないまま終わるものは、呼び出しも一緒に記録にする
    const use = this.#toolUse(turnID, item);
    this.#begun.delete(id);
    const { output, isError } = resultOf(item);
    return [...use, { kind: "tool_result", at, toolUseID: id, output, isError, messageID: pointID(turnID, id) }];
  }

  // denied はフックが断った道具を、失敗した呼び出しとして記録にする。
  // 会話に作業(item)が残らず、書き直しの戻り先にできないので、messageID は付けない。
  denied(d: Denied): timeline.Event[] {
    const at = new Date();
    const toolUseID = d.toolUseID || randomUUID();
    const { toolName, input } = deniedTool(d);
    return [
      { kind: "tool_use", at, toolUseID, toolName, input, ...this.#replyTo(d.turnID) },
      { kind: "tool_result", at, toolUseID, output: d.reason, isError: true },
    ];
  }

  #toolUse(turnID: string, item: Obj): timeline.Event[] {
    const tool = toolOf(item);
    const id = str(item["id"]);
    if (tool === undefined || this.#begun.has(id)) return [];
    this.#begun.add(id);
    return [
      {
        kind: "tool_use",
        at: new Date(),
        toolUseID: id,
        toolName: tool.name,
        input: tool.input,
        messageID: pointID(turnID, id),
        ...this.#replyTo(turnID),
      },
    ];
  }

  #enter(turnID: string): void {
    if (turnID === this.#turn) return;
    this.#turn = turnID;
    this.#readTo = [];
  }

  #replyTo(turnID: string): { replyTo?: readonly string[] } {
    this.#enter(turnID);
    return this.#readTo.length === 0 ? {} : { replyTo: [...this.#readTo] };
  }
}

// turnEnd はターンの終わりを記録にする。中断は利用者が頼んだことなので、エラーにしない。
export function turnEnd(threadID: string, turn: Obj): timeline.TurnEndEvent {
  const isError = turn["status"] === "failed";
  const text = isError ? str(obj(turn["error"])["message"]) || "理由は不明です" : "";
  return { kind: "turn_end", at: new Date(), sessionID: threadID, text, isError };
}

// 利用者に求める許可確認。answer は答えを app-server への返事に直す。input は記録に残した入力(質問なら答えを足したもの)。
export type Approval = {
  readonly toolName: string;
  readonly input: unknown;
  answer(allow: boolean, input: unknown): Obj;
};

// approvalOf は app-server の要求を許可確認に直す。item は確認の対象の作業(知らせが先に届いていれば)。
// 利用者に聞かずに断るものは、返事だけを返す。許可確認でない要求は undefined。
export function approvalOf(method: string, params: Obj, item: Obj): Approval | { readonly reply: Obj } | undefined {
  const reason = str(params["reason"]);
  const because = reason === "" ? {} : { reason };
  // 許可はその 1 回だけにする(同じ会話でずっと許す答えは返さない)
  const decide = (allow: boolean) => ({ decision: allow ? "accept" : "decline" });
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const command = commandOf(params["command"]);
      const host = str(obj(params["networkApprovalContext"])["host"]);
      const extra = params["additionalPermissions"] ?? undefined;
      const input = {
        ...(command === "" ? {} : { command }),
        ...(host === "" ? {} : { host }),
        ...because,
        ...(extra === undefined ? {} : { additionalPermissions: extra }),
      };
      return { toolName: "Bash", input, answer: decide };
    }
    case "item/fileChange/requestApproval": {
      const root = str(params["grantRoot"]);
      const input = { ...patchInput(item), ...because, ...(root === "" ? {} : { grantRoot: root }) };
      return { toolName: "apply_patch", input, answer: decide };
    }
    case "item/permissions/requestApproval": {
      // 求められたものだけを、このターンのあいだだけ渡す。null の項目は返せない
      const asked = obj(params["permissions"]);
      const permissions = Object.fromEntries(Object.entries(asked).filter(([, v]) => v !== null));
      return {
        toolName: "request_permissions",
        input: { ...because, permissions },
        answer: (allow) => ({ permissions: allow ? permissions : {}, scope: "turn" }),
      };
    }
    case "item/tool/requestUserInput":
      return questionOf(params);
    case "mcpServer/elicitation/request": {
      const form = obj(obj(params["requestedSchema"])["properties"]);
      // 入力の要らない確認(MCP の道具を使ってよいかなど)だけを聞く。入力欄を出す画面は無い
      if (params["mode"] !== "form" || Object.keys(form).length > 0) {
        return { reply: { action: "decline", content: null, _meta: null } };
      }
      return {
        toolName: `mcp__${str(params["serverName"])}`,
        input: { message: str(params["message"]) },
        answer: (allow) => ({ action: allow ? "accept" : "decline", content: allow ? {} : null, _meta: null }),
      };
    }
  }
  return undefined;
}

// questionOf は質問を、Claude の AskUserQuestion の形にする。答えは質問の文ごとに届くので、codex の質問の ID に戻す。
// 秘密の値を聞くものは、答えが会話の記録に残るので、聞かずに答え無しを返す。
function questionOf(params: Obj): Approval | { readonly reply: Obj } {
  const questions = arr(params["questions"]).map(obj);
  if (questions.some((q) => q["isSecret"] === true)) return { reply: { answers: {} } };
  return {
    toolName: askTool,
    input: {
      questions: questions.map((q) => ({
        question: str(q["question"]),
        header: str(q["header"]),
        multiSelect: false,
        options: arr(q["options"])
          .map(obj)
          .map((o) => ({ label: str(o["label"]), description: str(o["description"]) })),
      })),
    },
    answer: (allow, input) => {
      const given = obj(obj(input)["answers"]);
      const pairs = questions.flatMap((q) => {
        const text = str(given[str(q["question"])]);
        return allow && text !== "" ? [[str(q["id"]), { answers: [text] }] as const] : [];
      });
      return { answers: Object.fromEntries(pairs) };
    },
  };
}

// CatalogModel は model/list の 1 行。Codex だけの段階(ultra など)は efforts に入れない。
export type CatalogModel = {
  readonly model: model.Model;
  readonly isDefault: boolean;
  // エフォートを選ばないときに使われる段階。知らない段階なら ""。
  readonly defaultEffort: model.Effort;
};

// modelsOf は model/list の返事を読む。名前が使えない形の行と、隠されたモデルは捨てる。
export function modelsOf(rows: readonly unknown[]): CatalogModel[] {
  return rows.map(obj).flatMap((m) => {
    if (m["hidden"] === true) return [];
    let id: model.ID;
    try {
      id = models.newID(str(m["model"]));
    } catch {
      return [];
    }
    const levels = arr(m["supportedReasoningEfforts"]).map((e) => obj(e)["reasoningEffort"]);
    const efforts = models.efforts.filter((e) => levels.includes(e));
    return [
      {
        model: new models.Model({ id, name: str(m["displayName"]) || id.toString(), efforts }),
        isDefault: m["isDefault"] === true,
        defaultEffort: effortOf(m["defaultReasoningEffort"]),
      },
    ];
  });
}

function effortOf(v: unknown): model.Effort {
  return models.efforts.find((e) => e === v) ?? "";
}

// appliedOf は会話の設定から、実際に使われるモデルとエフォートを読む。エフォートが無ければ、そのモデルの初期の段階。
export function appliedOf(name: string, effort: unknown, list: readonly CatalogModel[]): model.Applied | undefined {
  if (name === "") return undefined;
  const row = list.find((m) => m.model.id.toString() === name);
  const isSet = effort !== null && effort !== undefined;
  return { name: row?.model.name ?? name, effort: isSet ? effortOf(effort) : (row?.defaultEffort ?? "") };
}

// contextOf は thread/tokenUsage/updated からコンテキストの使用率を読む。最後の要求の大きさが、いま入っている量になる。
// 上限が分からなければ undefined。
export function contextOf(params: Obj): usage.Context | undefined {
  const u = obj(params["tokenUsage"]);
  const tokens = num(obj(u["last"])["totalTokens"]);
  const maxTokens = num(u["modelContextWindow"]);
  if (tokens === undefined || maxTokens === undefined || maxTokens <= 0) return undefined;
  return new usage.Context({ percent: Math.round((tokens / maxTokens) * 100), tokens, maxTokens });
}
