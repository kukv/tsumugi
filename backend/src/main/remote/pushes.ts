// ほかの PC から届いたメッセージを、手元の画面・通知・件数に振り分ける。
// 中身は相手から届いたものなので、形を確かめ、決めた項目だけを組み直して渡す。
import type { Notice } from "../../app/attention/watcher";
import * as agent from "../../domain/agent/agent";
import * as task from "../../domain/task/task";
import { parseRequestData } from "../notifier";
import type { LocalSend } from "../publisher";

export type PushDeps = {
  readonly send: LocalSend;
  readonly notify: (from: Source, n: Notice) => void;
  readonly count: (machine: string, count: number) => void;
};

type Source = { readonly id: string; readonly name: string };

const maxTitle = 200;
const maxBody = 1000;
const maxWord = 64;
const maxCount = 9999;

// routePush は 1 通を振り分ける。形が違うか、知らない名前なら捨てる。投げない。
export function routePush(d: PushDeps, from: Source, name: string, payload: unknown): void {
  try {
    const p = (payload ?? {}) as Record<string, unknown>;
    switch (name) {
      case "agentEvent":
        forward(d, from, name, { agentId: agentID(p["agentId"]), kind: text(p["kind"], maxWord) });
        return;
      case "agentStatus":
        forward(d, from, name, { agentId: agentID(p["agentId"]), status: text(p["status"], maxWord) });
        return;
      case "taskChanged":
        forward(d, from, name, { taskId: task.parseID(text(p["taskId"], maxWord)).toString() });
        return;
      case "notice": {
        text(p["requestId"], maxTitle);
        const request = parseRequestData(p);
        d.notify(from, { request, title: clip(p["title"], maxTitle), body: clip(p["body"], maxBody) });
        return;
      }
      case "withdraw":
        // Electrobun に出した通知を消す API が無いので、手元の通知と同じく何もしない
        return;
      case "badge": {
        const count = p["count"];
        if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
          throw new Error("件数ではありません");
        d.count(from.id, Math.min(count, maxCount));
        return;
      }
      default:
        throw new Error("知らない名前です");
    }
  } catch {
    // 投げた文には届いた中身が入りうるので、残さない
    console.warn("ほかの PC から届いたメッセージを捨てます", { machine: from.id, name: name.slice(0, maxWord) });
  }
}

function forward(d: PushDeps, from: Source, name: string, payload: unknown): void {
  d.send("remoteEvent", { machine: from.id, name, payload });
}

const agentID = (v: unknown): string => agent.parseID(text(v, maxWord)).toString();

function text(v: unknown, max: number): string {
  if (typeof v !== "string" || v === "" || v.length > max) throw new Error("中身の形が違います");
  return v;
}

function clip(v: unknown, max: number): string {
  if (typeof v !== "string") throw new Error("中身の形が違います");
  const chars = [...v];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : v;
}
