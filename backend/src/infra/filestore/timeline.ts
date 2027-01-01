// エージェントごとの記録(events/<agent>.jsonl)の保存。
import type { FileHandle } from "node:fs/promises";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { z } from "zod";
import type * as apporchestration from "../../app/orchestration/service";
import type * as appsession from "../../app/session/repository";
import type * as apptask from "../../app/task/deps";
import type * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import { errorText } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { cleanName } from "../../domain/remote/remote";
import * as timeline from "../../domain/timeline/timeline";
import { code, dirPerm, filePerm, wrap } from "./files";
import * as schema from "./schema";
import type { Store } from "./store";

// 記録に残す添付 1 つ(中身は入れない)。
const attachmentRow = schema.row({
  id: schema.text,
  name: schema.text,
  path: schema.text,
  size: schema.integer,
  media: schema.text,
  inline: schema.flag,
});
type AttachmentRow = z.infer<typeof attachmentRow>;

// events/<agent>.jsonl の 1 行(溜め置きの 1 件も同じ形)。
export const eventRow = schema.row({
  kind: schema.text,
  at: schema.time,
  role: schema.optionalText,
  text: schema.optionalText,
  from: schema.optionalText,
  to: schema.optionalText,
  sessionId: schema.optionalText,
  toolUseId: schema.optionalText,
  toolName: schema.optionalText,
  input: z
    .unknown()
    .optional()
    .transform((v) => v ?? undefined),
  output: schema.optionalText,
  isError: schema.onlyTrue,
  requestId: schema.optionalText,
  outcome: schema.optionalText,
  answers: z
    .record(z.string(), schema.text)
    .nullish()
    .transform((v) => schema.sorted(Object.entries(v ?? {}))),
  messageId: schema.optionalText,
  responseId: schema.optionalText,
  resumeAt: schema.optionalText,
  replyTo: schema.optionalList(schema.text),
  attachments: schema.optionalList(attachmentRow),
  via: schema.optionalText,
});
export type EventRow = z.infer<typeof eventRow>;

// 記録を行にする。項目の順と、空なら書かないことは、スキーマがそろえる。
export function newEventRow(ev: timeline.Event): EventRow {
  return schema.parse(eventRow, { kind: ev.kind, at: ev.at.toISOString(), ...fieldsOf(ev) });
}

// 種類ごとの項目。
function fieldsOf(ev: timeline.Event): Partial<EventRow> {
  switch (ev.kind) {
    case "session":
      return { sessionId: ev.sessionID };
    case "message":
      return {
        role: ev.role,
        text: ev.text,
        from: ev.from,
        to: ev.to,
        messageId: ev.messageID,
        responseId: ev.responseID,
        replyTo: ev.replyTo && [...ev.replyTo],
        attachments: ev.attachments?.map(newAttachmentRow),
        via: ev.via,
      };
    case "tool_use":
      return {
        toolUseId: ev.toolUseID,
        toolName: ev.toolName,
        input: ev.input ?? undefined,
        messageId: ev.messageID,
        responseId: ev.responseID,
        replyTo: ev.replyTo && [...ev.replyTo],
      };
    case "tool_result":
      return {
        toolUseId: ev.toolUseID,
        output: ev.output,
        isError: ev.isError || undefined,
        messageId: ev.messageID,
      };
    case "permission_request":
      return { requestId: ev.requestID, toolName: ev.toolName, input: ev.input ?? undefined };
    case "permission_resolved":
      return {
        requestId: ev.requestID,
        outcome: ev.outcome,
        answers: ev.answers && Object.fromEntries(ev.answers),
      };
    case "turn_end":
      return { sessionId: ev.sessionID, text: ev.text, isError: ev.isError || undefined };
    case "error":
      return { text: ev.text };
    case "rewrite":
      return { messageId: ev.messageID, resumeAt: ev.resumeAt };
    case "notice_sent":
      return { messageId: ev.messageID };
    case "compacted":
    case "cleared":
    case "session_lost":
      return {};
    default:
      return ev satisfies never;
  }
}

function newAttachmentRow(f: attachment.Attachment): AttachmentRow {
  return {
    id: f.id.toString(),
    name: f.name.toString(),
    path: f.path.toString(),
    size: f.size,
    media: f.media,
    inline: f.inline,
  };
}

// 行を記録に戻す。値が正しくなければ投げる。
// 話し手・結果・添付は、その種類で使わない行でも確かめる(壊れた行を黙って読まないため)。
export function eventToDomain(r: EventRow): timeline.Event {
  const kind = timeline.parseKind(r.kind);
  const at = new Date(r.at);
  const role = r.role === undefined ? undefined : timeline.parseRole(r.role);
  const outcome = r.outcome === undefined ? undefined : timeline.parseOutcome(r.outcome);
  const attachments = r.attachments?.map(attachmentToDomain);
  // 名前は、ファイルを書き換えられても見えない文字が画面に出ないように、受けたときと同じに整える。
  const via = r.via === undefined ? undefined : cleanName(r.via);
  const { from, to, input, resumeAt, replyTo, text = "", output = "", isError = false } = r;
  const { messageId: messageID, responseId: responseID, sessionId: sessionID } = r;
  const { toolUseId: toolUseID = "", toolName = "", requestId: requestID = "" } = r;
  switch (kind) {
    case "session":
      return { kind, at, sessionID: sessionID ?? "" };
    case "message":
      return { kind, at, role, text, from, to, messageID, responseID, replyTo, attachments, via };
    case "tool_use":
      return { kind, at, toolUseID, toolName, input, messageID, responseID, replyTo };
    case "tool_result":
      return { kind, at, toolUseID, output, isError, messageID };
    case "permission_request":
      return { kind, at, requestID, toolName, input };
    case "permission_resolved":
      return { kind, at, requestID, outcome, answers: r.answers && new Map(Object.entries(r.answers)) };
    case "turn_end":
      return { kind, at, sessionID, text, isError };
    case "error":
      return { kind, at, text };
    case "rewrite":
      return { kind, at, messageID: messageID ?? "", resumeAt };
    case "notice_sent":
      return { kind, at, messageID: messageID ?? "" };
    case "compacted":
    case "cleared":
      return { kind, at };
    default:
      return kind satisfies never;
  }
}

function attachmentToDomain(r: AttachmentRow): attachment.Attachment {
  return new attachment.Attachment({
    id: attachment.parseID(r.id),
    name: attachment.newName(r.name),
    path: fspath.newAbs(r.path),
    size: r.size,
    media: attachment.parseMedia(r.media),
    inline: r.inline,
  });
}

// TimelineRepository は app/session の TimelineRepository の実装。
export class TimelineRepository
  implements appsession.TimelineRepository, apporchestration.Timeline, apptask.AgentDataDeleter
{
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private path(id: agent.ID): string {
    return this.store.dir.join("events", `${id.toString()}.jsonl`).toString();
  }

  append(id: agent.ID, ev: timeline.Event): Promise<void> {
    return this.appendAll(id, [ev]);
  }

  appendAll(id: agent.ID, evs: readonly timeline.Event[]): Promise<void> {
    if (evs.length === 0) return Promise.resolve();
    let lines = evs.map((ev) => JSON.stringify(newEventRow(ev))).join("\n");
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
  list(id: agent.ID): Promise<timeline.Event[]> {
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
          row = schema.parse(eventRow, JSON.parse(line));
        } catch {
          continue;
        }
        try {
          out.push(eventToDomain(row));
        } catch (e) {
          throw new Error(`記録 ${id.toString()} が壊れています: ${errorText(e)}`, { cause: e });
        }
      }
      return out;
    });
  }

  delete(id: agent.ID): Promise<void> {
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
