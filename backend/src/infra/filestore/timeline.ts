// エージェントごとの記録(events/<agent>.jsonl)の保存。
import type { FileHandle } from "node:fs/promises";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import type * as apporchestration from "../../app/orchestration/service";
import type * as appsession from "../../app/session/repository";
import type * as apptask from "../../app/task/service";
import type * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import * as fspath from "../../domain/fspath/fspath";
import { compare } from "../../domain/strings";
import * as timeline from "../../domain/timeline/timeline";
import { message } from "../proc/proc";
import * as decode from "./decode";
import { code, dirPerm, filePerm, type Store, wrap } from "./store";

// AttachmentRow は記録に残す添付 1 つ(中身は入れない)。
export type AttachmentRow = {
  id: string;
  name: string;
  path: string;
  size: number;
  media: string;
  inline: boolean;
};

// EventRow は events/<agent>.jsonl の 1 行(溜め置きの 1 件も同じ形)。
export type EventRow = {
  kind: string;
  at: Date;
  role: string;
  text: string;
  from: string;
  to: string;
  sessionId: string;
  toolUseId: string;
  toolName: string;
  input: unknown; // 無ければ null
  output: string;
  isError: boolean;
  requestId: string;
  outcome: string;
  answers: Map<string, string>;
  messageId: string;
  responseId: string;
  resumeAt: string;
  replyTo: string[];
  attachments: AttachmentRow[];
};

export function newEventRow(ev: timeline.Event): EventRow {
  return {
    kind: ev.kind,
    at: ev.at,
    role: ev.role,
    text: ev.text,
    from: ev.from,
    to: ev.to,
    sessionId: ev.sessionID,
    toolUseId: ev.toolUseID,
    toolName: ev.toolName,
    input: ev.input,
    output: ev.output,
    isError: ev.isError,
    requestId: ev.requestID,
    outcome: ev.outcome,
    answers: new Map(ev.answers),
    messageId: ev.messageID,
    responseId: ev.responseID,
    resumeAt: ev.resumeAt,
    replyTo: [...ev.replyTo],
    attachments: ev.attachments.map((f) => ({
      id: f.id.toString(),
      name: f.name.toString(),
      path: f.path.toString(),
      size: f.size,
      media: f.media,
      inline: f.inline,
    })),
  };
}

// encodeEventRow は前の版から引き継いだ項目の順の JSON にする(omitempty の項目は空なら書かない)。
export function encodeEventRow(r: EventRow): Record<string, unknown> {
  const out: Record<string, unknown> = { kind: r.kind, at: decode.formatTime(r.at) };
  const put = (key: string, v: string) => {
    if (v !== "") out[key] = v;
  };
  put("role", r.role);
  put("text", r.text);
  put("from", r.from);
  put("to", r.to);
  put("sessionId", r.sessionId);
  put("toolUseId", r.toolUseId);
  put("toolName", r.toolName);
  if (r.input !== null && r.input !== undefined) out["input"] = r.input;
  put("output", r.output);
  if (r.isError) out["isError"] = true;
  put("requestId", r.requestId);
  put("outcome", r.outcome);
  if (r.answers.size > 0) {
    // キーの順に並べる
    const keys = [...r.answers.keys()].sort(compare);
    out["answers"] = Object.fromEntries(keys.map((k) => [k, r.answers.get(k)]));
  }
  put("messageId", r.messageId);
  put("responseId", r.responseId);
  put("resumeAt", r.resumeAt);
  if (r.replyTo.length > 0) out["replyTo"] = r.replyTo;
  if (r.attachments.length > 0) out["attachments"] = r.attachments;
  return out;
}

function decodeAttachmentRow(v: unknown): AttachmentRow {
  const w = "attachmentRow";
  const o = decode.object(v, w);
  return {
    id: decode.str(o, "id", w),
    name: decode.str(o, "name", w),
    path: decode.str(o, "path", w),
    size: decode.int(o, "size", w),
    media: decode.str(o, "media", w),
    inline: decode.bool(o, "inline", w),
  };
}

// decodeEventRow は JSON の値を行に読む。型が違えば投げる。
export function decodeEventRow(v: unknown): EventRow {
  const w = "eventRow";
  const o = decode.object(v, w);
  const answers = new Map<string, string>();
  for (const [q, a] of Object.entries(decode.object(decode.field(o, "answers"), `${w}.answers`))) {
    if (a !== null && typeof a !== "string") {
      throw new Error(`json: cannot unmarshal ${typeof a} into Go value ${w}.answers of type string`);
    }
    answers.set(q, a ?? "");
  }
  const input = decode.field(o, "input");
  return {
    kind: decode.str(o, "kind", w),
    at: decode.time(o, "at", w),
    role: decode.str(o, "role", w),
    text: decode.str(o, "text", w),
    from: decode.str(o, "from", w),
    to: decode.str(o, "to", w),
    sessionId: decode.str(o, "sessionId", w),
    toolUseId: decode.str(o, "toolUseId", w),
    toolName: decode.str(o, "toolName", w),
    input: input === undefined ? null : input,
    output: decode.str(o, "output", w),
    isError: decode.bool(o, "isError", w),
    requestId: decode.str(o, "requestId", w),
    outcome: decode.str(o, "outcome", w),
    answers,
    messageId: decode.str(o, "messageId", w),
    responseId: decode.str(o, "responseId", w),
    resumeAt: decode.str(o, "resumeAt", w),
    replyTo: decode.stringList(o, "replyTo", w),
    attachments: decode.list(o, "attachments", w, decodeAttachmentRow),
  };
}

// eventToDomain は role と outcome が空のときは空のまま戻す(message / permission_resolved 以外では使わない)。
export function eventToDomain(r: EventRow): timeline.Event {
  const kind = timeline.parseKind(r.kind);
  return new timeline.Event({
    kind,
    at: r.at,
    role: r.role === "" ? "" : timeline.parseRole(r.role),
    text: r.text,
    from: r.from,
    to: r.to,
    sessionID: r.sessionId,
    toolUseID: r.toolUseId,
    toolName: r.toolName,
    input: r.input,
    output: r.output,
    isError: r.isError,
    requestID: r.requestId,
    outcome: r.outcome === "" ? "" : timeline.parseOutcome(r.outcome),
    answers: new Map(r.answers),
    messageID: r.messageId,
    responseID: r.responseId,
    resumeAt: r.resumeAt,
    replyTo: r.replyTo,
    attachments: r.attachments.map(
      (f) =>
        new attachment.Attachment({
          id: attachment.parseID(f.id),
          name: attachment.newName(f.name),
          path: fspath.newAbs(f.path),
          size: f.size,
          media: attachment.parseMedia(f.media),
          inline: f.inline,
        }),
    ),
  });
}

// TimelineRepository は app/session の TimelineRepository の実装。
export class TimelineRepository
  implements appsession.TimelineRepository, apporchestration.Timeline, apptask.TimelineDeleter
{
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(id: agent.ID): string {
    return this.store.dir.join("events", `${id.toString()}-${process.pid}.jsonl`).toString();
  }

  append(id: agent.ID, ev: timeline.Event, signal?: AbortSignal): Promise<void> {
    return this.appendAll(id, [ev], signal);
  }

  appendAll(id: agent.ID, evs: readonly timeline.Event[], _signal?: AbortSignal): Promise<void> {
    if (evs.length === 0) return Promise.resolve();
    let lines = evs.map((ev) => JSON.stringify(encodeEventRow(newEventRow(ev)))).join("\n");
    return this.store.locked(async () => {
      try {
        await mkdir(this.store.dir.join("events").toString(), { recursive: true, mode: dirPerm });
      } catch (e) {
        throw wrap("events を作れません", e);
      }
      let f: FileHandle;
      try {
        f = await open(this.path(id), "a+", filePerm);
      } catch (e) {
        throw wrap("記録を開けません", e);
      }
      // 途中で切れた最終行(末尾が改行でない)の後ろに続けて書くと、新しい行まで壊れる。
      try {
        const { size } = await f.stat();
        if (size > 0) {
          const last = new Uint8Array(1);
          const { bytesRead } = await f.read(last, 0, 1, size - 1);
          if (bytesRead === 1 && last[0] !== 0x0a) {
            lines = `\n${lines}`;
          }
        }
      } catch {
        // 末尾を読めなければ、そのまま続けて書く
      }
      try {
        await f.appendFile(`${lines}\n`);
      } catch (e) {
        await f.close().catch(() => {});
        throw wrap("記録を書けません", e);
      }
      await f.close();
    });
  }

  // list は記録を古い順に返す。JSON として読めない行(途中で切れた最終行など)は読み飛ばす。
  // JSON として読めても検証に通らない行は投げる。
  list(id: agent.ID, _signal?: AbortSignal): Promise<timeline.Event[]> {
    return this.store.locked(async () => {
      let text: string;
      try {
        text = await readFile(this.path(id), "utf8");
      } catch (e) {
        if (code(e) === "ENOENT") return [];
        throw wrap("記録を開けません", e);
      }
      const out: timeline.Event[] = [];
      for (const line of text.split("\n")) {
        if (line === "") continue;
        let row: EventRow;
        try {
          row = decodeEventRow(decode.parseJSON(line));
        } catch {
          continue;
        }
        try {
          out.push(eventToDomain(row));
        } catch (e) {
          throw new Error(`記録 ${id.toString()} が壊れています: ${message(e)}`, { cause: e });
        }
      }
      return out;
    });
  }

  delete(id: agent.ID, _signal?: AbortSignal): Promise<void> {
    return this.store.locked(async () => {
      try {
        await rm(this.path(id));
      } catch (e) {
        if (code(e) === "ENOENT") return;
        throw wrap("記録を消せません", e);
      }
    });
  }
}
