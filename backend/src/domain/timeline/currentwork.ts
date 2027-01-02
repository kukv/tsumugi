// 未完了の道具と確認から、一覧に出す 1 行を組み立てる。
import { readObject } from "./decode";
import type * as event from "./event";
import { Tool } from "./item";
import { askTool } from "./question";

export type CurrentWork = { readonly text: string; readonly detail: string };

type Pending = { readonly id: string; readonly work: CurrentWork };
const state = Symbol();

export type Progress = {
  readonly [state]: {
    readonly tools: readonly Pending[];
    readonly permissions: readonly Pending[];
  };
};

export const noProgress: Progress = { [state]: { tools: [], permissions: [] } };

function replace(items: readonly Pending[], id: string, work: CurrentWork): readonly Pending[] {
  return [...without(items, id), { id, work }];
}

function without(items: readonly Pending[], id: string): readonly Pending[] {
  return items.filter((item) => item.id !== id);
}

export function advance(p: Progress, ev: event.Event): Progress {
  const { tools, permissions } = p[state];
  switch (ev.kind) {
    case "tool_use":
      return { [state]: { tools: replace(tools, ev.toolUseID, toolWork(ev.toolName, ev.input, false)), permissions } };
    case "tool_result":
      return { [state]: { tools: without(tools, ev.toolUseID), permissions } };
    case "permission_request": {
      const work = ev.toolName === askTool ? { text: "回答待ち", detail: "" } : toolWork(ev.toolName, ev.input, true);
      return { [state]: { tools, permissions: replace(permissions, ev.requestID, work) } };
    }
    case "permission_resolved":
      return { [state]: { tools, permissions: without(permissions, ev.requestID) } };
    case "turn_end":
      // 並行して届いた確認は、ターンの終わりを受けても返事を待ち続ける。
      return { [state]: { tools: [], permissions } };
    default:
      return p;
  }
}

export function describe(p: Progress): CurrentWork {
  const { permissions, tools } = p[state];
  return permissions.at(-1)?.work ?? tools.at(-1)?.work ?? { text: "応答を作成中", detail: "" };
}

function toolWork(name: string, input: unknown, waiting: boolean): CurrentWork {
  const label = new Tool({ name }).label();
  const { target, detail } = name.startsWith("mcp__tsumugi__") ? { target: "", detail: "" } : toolTarget(input);
  const text = waiting
    ? `許可待ち: ${label}${target === "" ? "" : " " + target}`
    : `${label}${target === "" ? "" : ": " + target}`;
  return { text, detail };
}

function toolTarget(input: unknown): { target: string; detail: string } {
  const fields = readObject(input) ?? {};
  for (const key of ["file_path", "path", "notebook_path"]) {
    const path = fields[key];
    if (typeof path === "string" && path !== "") {
      const fileName =
        firstLine(path)
          .replace(/[/\\]+$/u, "")
          .split(/[/\\]/u)
          .at(-1) ?? "";
      return { target: cutTarget(fileName), detail: path };
    }
  }
  const detail = typeof input === "string" ? input : (Object.values(fields).find((v) => typeof v === "string") ?? "");
  return { target: cutTarget(firstLine(detail)), detail };
}

function firstLine(text: string): string {
  const end = text.search(/[\r\n\u2028\u2029]/u);
  return end < 0 ? text : text.slice(0, end);
}

function cutTarget(text: string): string {
  const limit = 80;
  let head = "";
  let count = 0;
  for (const character of text) {
    if (count === limit) return head + "…";
    head += character;
    count++;
  }
  return head;
}
