import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import * as timeline from "../../domain/timeline/timeline";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as timelinetest from "../../timelinetest/timelinetest";
import { abs, open, setup, tempDir } from "./helpers.test";
import { parse } from "./schema";
import { eventRow, eventToDomain, newEventRow } from "./timeline";

setup();

describe("TestTimelineRoundTrip", () => {
  test("TimelineRoundTrip", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    // Date はミリ秒までなので、秒の小数が往復することを 456 ミリ秒で確かめる。
    const at = new Date(Date.UTC(2026, 11, 20, 1, 2, 3, 456));
    const want = [
      timelinetest.event({ kind: "session", at, sessionID: "s1" }),
      timelinetest.event({ kind: "message", at, role: "user", text: "やって" }),
      timelinetest.event({
        kind: "tool_use",
        at,
        toolUseID: "tu1",
        toolName: "Bash",
        input: { command: "ls" },
      }),
      timelinetest.event({ kind: "tool_result", at, toolUseID: "tu1", output: "ok", isError: true }),
      timelinetest.event({
        kind: "permission_request",
        at,
        requestID: "r1",
        toolName: "Bash",
        input: { command: "rm" },
      }),
      timelinetest.event({ kind: "permission_resolved", at, requestID: "r1", outcome: "deny" }),
      timelinetest.event({
        kind: "permission_request",
        at,
        requestID: "q1",
        toolName: "AskUserQuestion",
        input: { questions: [] },
      }),
      timelinetest.event({
        kind: "permission_resolved",
        at,
        requestID: "q1",
        outcome: "allow",
        answers: new Map([["色は？", "青"]]),
      }),
      timelinetest.event({ kind: "turn_end", at, text: "done", sessionID: "s1", isError: true }),
      timelinetest.event({ kind: "error", at, text: "boom" }),
      timelinetest.event({ kind: "message", at, role: "user", text: "直して", messageID: "u1" }),
      timelinetest.event({ kind: "rewrite", at, messageID: "u1", resumeAt: "a1" }),
      timelinetest.event({ kind: "notice_sent", at, messageID: "n1" }),
      timelinetest.event({ kind: "compacted", at }),
      timelinetest.event({ kind: "cleared", at }),
      timelinetest.event({
        kind: "message",
        at,
        role: "assistant",
        text: "はい",
        messageID: "a1",
        responseID: "msg_1",
        replyTo: ["n1"],
      }),
      timelinetest.event({
        kind: "tool_use",
        at,
        toolUseID: "t2",
        toolName: "Bash",
        input: {},
        messageID: "a2",
        replyTo: ["u1"],
      }),
    ];
    const s = open(dir);
    for (const ev of want) {
      await s.timeline().append(id, ev);
    }
    expect(await open(dir).timeline().list(id)).toEqual(want);
    await s.timeline().delete(id);
    // ファイルがなくても投げない
    await s.timeline().delete(id);
    expect(await s.timeline().list(id)).toEqual([]);
  });
});

function eventsFile(dir: string, id: agent.ID): string {
  return path.join(dir, "events", `${id.toString()}.jsonl`);
}

function writeTruncated(dir: string, id: agent.ID): void {
  mkdirSync(path.join(dir, "events"), { recursive: true, mode: 0o750 });
  // 1 行目は完全、2 行目は途中で切れている。
  const content = `{"kind":"error","at":"2026-12-20T00:00:00Z","text":"first"}` + "\n" + `{"kind":"mess`;
  writeFileSync(eventsFile(dir, id), content, { mode: 0o600 });
}

describe("TestTimelineIgnoresTruncatedLastLine", () => {
  test("TimelineIgnoresTruncatedLastLine", async () => {
    const dir = tempDir();
    const id = agent.newID();
    writeTruncated(dir, id);
    const got = timelinetest.open(await open(abs(dir)).timeline().list(id));
    expect(got.length).toBe(1);
    expect(got[0]?.text).toBe("first");
    // ID を残す前の行
    expect(got[0]?.messageID).toBeUndefined();
    expect(got[0]?.resumeAt).toBeUndefined();
  });
});

describe("TestAppendAfterTruncatedTailKeepsNewEvent", () => {
  test("AppendAfterTruncatedTailKeepsNewEvent", async () => {
    const dir = tempDir();
    const id = agent.newID();
    writeTruncated(dir, id);
    const s = open(abs(dir));
    await s.timeline().append(id, timelinetest.event({ kind: "error", at: new Date(), text: "second" }));
    const got = timelinetest.open(await s.timeline().list(id));
    expect(got.length).toBe(2);
    expect(got[1]?.text).toBe("second");
    const more = ["third", "fourth"].map((text) => timelinetest.event({ kind: "error", at: new Date(), text }));
    await s.timeline().appendAll(id, more);
    expect(timelinetest.open(await s.timeline().list(id)).map((ev) => ev.text)).toEqual([
      "first",
      "second",
      "third",
      "fourth",
    ]);
  });
});

describe("TestEventFromToRoundTrip", () => {
  test("EventFromToRoundTrip", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const at = new Date(Date.UTC(2026, 11, 21, 1, 2, 3));
    const want = [
      timelinetest.event({
        kind: "message",
        at,
        role: "user",
        text: "進めて",
        from: timeline.fromLead,
      }),
      timelinetest.event({ kind: "message", at, role: "user", text: "見て", to: "aurora" }),
    ];
    const s = open(dir);
    for (const ev of want) {
      await s.timeline().append(id, ev);
    }
    expect(await open(dir).timeline().list(id)).toEqual(want);
  });
});

// アプリからの知らせ(送り手 timeline.fromApp)は、読み直しても送り手がそのまま戻る(画面と CLI に流す形がこれで決まる)。
describe("TestTimelineKeepsAppSender", () => {
  test("TimelineKeepsAppSender", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const want = [
      timelinetest.event({
        kind: "message",
        at: new Date(Date.UTC(2026, 11, 21, 1, 2, 3)),
        role: "user",
        from: timeline.fromApp,
        text: "引き継ぎ",
      }),
    ];
    await open(dir).timeline().append(id, want[0]);
    expect(await open(dir).timeline().list(id)).toEqual(want);
  });
});

describe("行の形", () => {
  // 時刻は秒の小数の末尾の 0 を落とした RFC 3339 で、空の項目は書かない。
  test("時刻と省く項目", async () => {
    const dir = tempDir();
    const id = agent.newID();
    const s = open(abs(dir));
    await s.timeline().append(id, timelinetest.event({ kind: "error", at: new Date(Date.UTC(2026, 11, 20)) }));
    await s
      .timeline()
      .append(id, timelinetest.event({ kind: "error", at: new Date(Date.UTC(2026, 11, 20, 0, 0, 0, 450)), text: "x" }));
    expect(readFileSync(eventsFile(dir, id), "utf8")).toBe(
      `{"kind":"error","at":"2026-12-20T00:00:00Z"}\n{"kind":"error","at":"2026-12-20T00:00:00.45Z","text":"x"}\n`,
    );
  });
  // 時刻は秒の小数を何桁でも、時差つきでも読む(Date はミリ秒まで)。
  test("時刻の読み方", async () => {
    const dir = tempDir();
    const id = agent.newID();
    mkdirSync(path.join(dir, "events"), { recursive: true });
    writeFileSync(
      eventsFile(dir, id),
      `{"kind":"error","at":"2026-12-20T09:00:00.123456789+09:00"}\n{"kind":"error","at":"not a time"}\n{"kind":"error","at":5}\n`,
    );
    const got = timelinetest.open(await open(abs(dir)).timeline().list(id));
    // 読めない時刻の行は、JSON として読めない行と同じく読み飛ばす
    expect(got.length).toBe(1);
    expect(got[0]?.at).toEqual(new Date(Date.UTC(2026, 11, 20, 0, 0, 0, 123)));
  });
  test("検証に通らない行は壊れた記録", async () => {
    const dir = tempDir();
    const id = agent.newID();
    mkdirSync(path.join(dir, "events"), { recursive: true });
    writeFileSync(eventsFile(dir, id), `{"kind":"nope","at":"2026-12-20T00:00:00Z"}\n`);
    await expect(open(abs(dir)).timeline().list(id)).rejects.toThrow(
      `記録 ${id.toString()} が壊れています: 入力が正しくありません: 記録の種類 "nope" が正しくありません`,
    );
  });
});

test("添付は中身を入れずに残し、読み直しても同じになる。無い行には項目を書かない", () => {
  const file = new attachment.Attachment({
    id: attachment.newID(),
    name: attachment.newName("画面.png"),
    path: fspathtest.abs("/att/画面.png"),
    size: 3,
    media: "image/png",
    inline: true,
  });
  const msg = { kind: "message", role: "user", at: new Date("2026-12-27T00:00:00Z") } as const;
  const row = (ev: timeline.Event): unknown => JSON.parse(JSON.stringify(newEventRow(ev)));
  const ev = timelinetest.event({ ...msg, attachments: [file] });
  expect(eventToDomain(parse(eventRow, row(ev)))).toEqual(ev);
  expect(row(timelinetest.event({ ...msg, text: "x" }))).not.toHaveProperty("attachments");
});

test("話し手の無い古い発言も読め、書き戻しても話し手を足さない", () => {
  const row = { kind: "message", at: "2026-12-20T00:00:00Z", text: "x", messageId: "u1" };
  const ev = eventToDomain(parse(eventRow, row));
  expect(ev).toMatchObject({ kind: "message", role: undefined, text: "x" });
  expect(JSON.parse(JSON.stringify(newEventRow(ev)))).toEqual(row);
});

describe("送った PC の名前", () => {
  const row = (via?: string) => ({ kind: "message", at: "2027-01-02T03:04:05Z", role: "user", text: "やあ", via });
  const read = (via?: string) => eventToDomain(parse(eventRow, row(via)));

  test("保存して読み直しても残る", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const want = timelinetest.event({ kind: "message", at: new Date(0), role: "user", text: "やあ", via: "居間の PC" });
    await open(dir).timeline().append(id, want);
    expect(await open(dir).timeline().list(id)).toEqual([want]);
  });

  test("無い行は、書き戻しても項目が増えない", () => {
    expect(JSON.stringify(newEventRow(read()))).toBe(JSON.stringify(row()));
  });

  test("添付があっても、行の最後に書く", () => {
    const file = new attachment.Attachment({
      id: attachment.newID(),
      name: attachment.newName("画面.png"),
      path: fspathtest.abs("/att/画面.png"),
      size: 3,
      media: "image/png",
      inline: true,
    });
    const ev = timelinetest.event({
      kind: "message",
      at: new Date("2027-01-02T03:04:05Z"),
      role: "user",
      text: "やあ",
      attachments: [file],
      via: "居間の PC",
    });
    const attachments = `[{"id":"${file.id.toString()}","name":"画面.png","path":${JSON.stringify(file.path.toString())},"size":3,"media":"image/png","inline":true}]`;
    expect(JSON.stringify(newEventRow(ev))).toBe(
      `{"kind":"message","at":"2027-01-02T03:04:05Z","role":"user","text":"やあ","attachments":${attachments},"via":"居間の PC"}`,
    );
  });

  test.each([
    ["居\u202e間\u200bの\n PC", "居間の PC"],
    ["\u200b", "名前の分からない PC"],
  ])("読むときに見えない文字を除く %j", (raw, want) => {
    expect(read(raw)).toMatchObject({ via: want });
  });

  test("空の名前は、無いものとして読む", () => {
    expect(read("")).toMatchObject({ text: "やあ", via: undefined });
  });
});
