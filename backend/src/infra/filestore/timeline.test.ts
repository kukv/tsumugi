import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import * as attachment from "../../domain/attachment/attachment";
import * as timeline from "../../domain/timeline/timeline";
import * as fspathtest from "../../fspathtest/fspathtest";
import { abs, open, setup, tempDir } from "./helpers.test";
import { decodeEventRow, encodeEventRow, eventToDomain, newEventRow } from "./timeline";

setup();

describe("TestTimelineRoundTrip", () => {
  test("TimelineRoundTrip", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    // Date はミリ秒までなので、秒の小数が往復することを 456 ミリ秒で確かめる。
    const at = new Date(Date.UTC(2026, 11, 20, 1, 2, 3, 456));
    const want = [
      new timeline.Event({ kind: timeline.kindSession, at, sessionID: "s1" }),
      new timeline.Event({ kind: timeline.kindMessage, at, role: timeline.roleUser, text: "やって" }),
      new timeline.Event({
        kind: timeline.kindToolUse,
        at,
        toolUseID: "tu1",
        toolName: "Bash",
        input: { command: "ls" },
      }),
      new timeline.Event({ kind: timeline.kindToolResult, at, toolUseID: "tu1", output: "ok", isError: true }),
      new timeline.Event({
        kind: timeline.kindPermission,
        at,
        requestID: "r1",
        toolName: "Bash",
        input: { command: "rm" },
      }),
      new timeline.Event({ kind: timeline.kindPermissionResolved, at, requestID: "r1", outcome: timeline.outcomeDeny }),
      new timeline.Event({
        kind: timeline.kindPermission,
        at,
        requestID: "q1",
        toolName: "AskUserQuestion",
        input: { questions: [] },
      }),
      new timeline.Event({
        kind: timeline.kindPermissionResolved,
        at,
        requestID: "q1",
        outcome: timeline.outcomeAllow,
        answers: new Map([["色は？", "青"]]),
      }),
      new timeline.Event({ kind: timeline.kindTurnEnd, at, text: "done", sessionID: "s1", isError: true }),
      new timeline.Event({ kind: timeline.kindError, at, text: "boom" }),
      new timeline.Event({ kind: timeline.kindMessage, at, role: timeline.roleUser, text: "直して", messageID: "u1" }),
      new timeline.Event({ kind: timeline.kindRewrite, at, messageID: "u1", resumeAt: "a1" }),
      new timeline.Event({ kind: timeline.kindNoticeSent, at, messageID: "n1" }),
      new timeline.Event({ kind: timeline.kindCompacted, at }),
      new timeline.Event({ kind: timeline.kindCleared, at }),
      new timeline.Event({
        kind: timeline.kindMessage,
        at,
        role: timeline.roleAssistant,
        text: "はい",
        messageID: "a1",
        responseID: "msg_1",
        replyTo: ["n1"],
      }),
      new timeline.Event({
        kind: timeline.kindToolUse,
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
    const got = await open(abs(dir)).timeline().list(id);
    expect(got.length).toBe(1);
    expect(got[0]?.text).toBe("first");
    // ID を残す前の行
    expect(got[0]?.messageID).toBe("");
    expect(got[0]?.resumeAt).toBe("");
  });
});

describe("TestAppendAfterTruncatedTailKeepsNewEvent", () => {
  test("AppendAfterTruncatedTailKeepsNewEvent", async () => {
    const dir = tempDir();
    const id = agent.newID();
    writeTruncated(dir, id);
    const s = open(abs(dir));
    await s.timeline().append(id, new timeline.Event({ kind: timeline.kindError, at: new Date(), text: "second" }));
    const got = await s.timeline().list(id);
    expect(got.length).toBe(2);
    expect(got[1]?.text).toBe("second");
    const more = ["third", "fourth"].map(
      (text) => new timeline.Event({ kind: timeline.kindError, at: new Date(), text }),
    );
    await s.timeline().appendAll(id, more);
    expect((await s.timeline().list(id)).map((ev) => ev.text)).toEqual(["first", "second", "third", "fourth"]);
  });
});

describe("TestEventFromToRoundTrip", () => {
  test("EventFromToRoundTrip", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const at = new Date(Date.UTC(2026, 11, 21, 1, 2, 3));
    const want = [
      new timeline.Event({
        kind: timeline.kindMessage,
        at,
        role: timeline.roleUser,
        text: "進めて",
        from: timeline.fromLead,
      }),
      new timeline.Event({ kind: timeline.kindMessage, at, role: timeline.roleUser, text: "見て", to: "aurora" }),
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
      new timeline.Event({
        kind: timeline.kindMessage,
        at: new Date(Date.UTC(2026, 11, 21, 1, 2, 3)),
        role: timeline.roleUser,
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
    await s
      .timeline()
      .append(id, new timeline.Event({ kind: timeline.kindError, at: new Date(Date.UTC(2026, 11, 20)) }));
    await s
      .timeline()
      .append(
        id,
        new timeline.Event({ kind: timeline.kindError, at: new Date(Date.UTC(2026, 11, 20, 0, 0, 0, 450)), text: "x" }),
      );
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
    const got = await open(abs(dir)).timeline().list(id);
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
  const msg = { kind: timeline.kindMessage, role: timeline.roleUser, at: new Date("2026-12-27T00:00:00Z") } as const;
  const row = (ev: timeline.Event) => encodeEventRow(newEventRow(ev));
  const ev = new timeline.Event({ ...msg, attachments: [file] });
  expect(eventToDomain(decodeEventRow(JSON.parse(JSON.stringify(row(ev)))))).toEqual(ev);
  expect(row(new timeline.Event({ ...msg, text: "x" }))).not.toHaveProperty("attachments");
});
