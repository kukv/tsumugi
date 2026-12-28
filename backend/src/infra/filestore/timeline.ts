// エージェントごとの記録(events/<agent>.jsonl)の保存。
import type { FileHandle } from "node:fs/promises";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { z } from "zod";
import type * as apporchestration from "../../app/orchestration/service";
import type * as appsession from "../../app/session/repository";
import type * as apptask from "../../app/task/service";
import type * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import { errorText } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import * as timeline from "../../domain/timeline/timeline";
import * as schema from "./schema";
import { code, dirPerm, filePerm, type Store, wrap } from "./store";

// 記録に残す添付 1 つ(中身は入れない)。
const attachmentRow = schema.row({
  id: schema.text,
  name: schema.text,
  path: schema.text,
  size: schema.integer,
  media: schema.text,
  inline: schema.flag,
});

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
});
export type EventRow = z.infer<typeof eventRow>;

export function newEventRow(ev: timeline.Event): EventRow {
  return {
    kind: ev.kind,
    at: schema.formatTime(ev.at),
    role: ev.role || undefined,
    text: ev.text || undefined,
    from: ev.from || undefined,
    to: ev.to || undefined,
    sessionId: ev.sessionID || undefined,
    toolUseId: ev.toolUseID || undefined,
    toolName: ev.toolName || undefined,
    input: ev.input ?? undefined,
    output: ev.output || undefined,
    isError: ev.isError || undefined,
    requestId: ev.requestID || undefined,
    outcome: ev.outcome || undefined,
    answers: schema.sorted(ev.answers),
    messageId: ev.messageID || undefined,
    responseId: ev.responseID || undefined,
    resumeAt: ev.resumeAt || undefined,
    replyTo: schema.unlessEmpty([...ev.replyTo]),
    attachments: schema.unlessEmpty(
      ev.attachments.map((f) => ({
        id: f.id.toString(),
        name: f.name.toString(),
        path: f.path.toString(),
        size: f.size,
        media: f.media,
        inline: f.inline,
      })),
    ),
  };
}

// eventToDomain は role と outcome が空のときは空のまま戻す(message / permission_resolved 以外では使わない)。
export function eventToDomain(r: EventRow): timeline.Event {
  const kind = timeline.parseKind(r.kind);
  return new timeline.Event({
    kind,
    at: new Date(r.at),
    role: r.role === undefined ? "" : timeline.parseRole(r.role),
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
    outcome: r.outcome === undefined ? "" : timeline.parseOutcome(r.outcome),
    answers: new Map(Object.entries(r.answers ?? {})),
    messageID: r.messageId,
    responseID: r.responseId,
    resumeAt: r.resumeAt,
    replyTo: r.replyTo,
    attachments: (r.attachments ?? []).map(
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
