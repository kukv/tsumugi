import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import * as agent from "../../domain/agent/agent";
import * as timeline from "../../domain/timeline/timeline";
import * as timelinetest from "../../timelinetest/timelinetest";
import { abs, open, setup, tempDir } from "./helpers.test";

setup();

describe("TestOutboxSurvivesReopen", () => {
  test("OutboxSurvivesReopen", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const at = Date.UTC(2026, 11, 21, 1, 2, 3);
    const want = [
      timelinetest.event({
        kind: "message",
        at: new Date(at),
        role: "user",
        text: "一つ目",
        from: timeline.fromLead,
      }),
      timelinetest.event({
        kind: "message",
        at: new Date(at + 1000),
        role: "user",
        text: "二つ目",
        to: "aurora",
      }),
    ];
    let s = open(dir);
    for (const ev of want) {
      await s.outbox().push(id, ev);
    }
    s = open(dir);
    expect(await s.outbox().list(id)).toEqual(want);
    await s.outbox().drop(id, 1);
    expect(await open(dir).outbox().list(id)).toEqual(want.slice(1));
  });
});

describe("TestOutboxEmptyAndDelete", () => {
  test("OutboxEmptyAndDelete", async () => {
    const dir = abs(tempDir());
    const s = open(dir);
    const id = agent.newID();
    const other = agent.newID();
    expect(await s.outbox().list(id)).toEqual([]);
    const ev = timelinetest.event({ kind: "message", at: new Date(), role: "user", text: "x" });
    for (const a of [id, id, other]) {
      await s.outbox().push(a, ev);
    }
    // 溜まっている数より多く drop しても空になるだけ
    await s.outbox().drop(id, 5);
    expect(await s.outbox().list(id)).toEqual([]);
    await s.outbox().delete(other);
    // 溜まっていなくても投げない
    await s.outbox().delete(other);
    expect(await open(dir).outbox().list(other)).toEqual([]);
  });
});

// 溜めたアプリからの知らせ(送り手 timeline.fromApp)は、読み直しても送り手がそのまま戻る(次に起動したとき「［tsumugi アプリより］」で流すため)。
describe("TestOutboxKeepsAppSender", () => {
  test("OutboxKeepsAppSender", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const want = [
      timelinetest.event({
        kind: "message",
        at: new Date(Date.UTC(2026, 11, 21, 1, 2, 3)),
        role: "user",
        from: timeline.fromApp,
        text: "知らせ",
      }),
    ];
    await open(dir).outbox().push(id, want[0]);
    expect(await open(dir).outbox().list(id)).toEqual(want);
  });
});

describe("TestOutboxPrepend", () => {
  test("OutboxPrepend", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const ev = (text: string) =>
      timelinetest.event({
        kind: "message",
        at: new Date(Date.UTC(2026, 11, 21, 1, 2, 3)),
        role: "user",
        text,
      });
    const s = open(dir);
    await s.outbox().push(id, ev("三"));
    await s.outbox().prepend(id, [ev("一"), ev("二")]);
    expect(await open(dir).outbox().list(id)).toEqual([ev("一"), ev("二"), ev("三")]);
    await s.outbox().replace(id, [ev("二")]);
    expect(await open(dir).outbox().list(id)).toEqual([ev("二")]);
    await s.outbox().replace(id, []);
    expect(await open(dir).outbox().list(id)).toEqual([]);
  });
});

test("溜め置きにメッセージでない記録があれば、壊れているとみなす", async () => {
  const dir = tempDir();
  const id = agent.newID();
  const row = { kind: "error", at: "2026-12-21T01:02:03Z", text: "x" };
  writeFileSync(path.join(dir, "state.json"), JSON.stringify({ version: 2, outbox: { [id.toString()]: [row] } }));
  await expect(open(abs(dir)).outbox().list(id)).rejects.toThrow(
    `state.json の溜め置き ${id.toString()}が壊れています: 入力が正しくありません: 溜め置きに入らない種類 "error" です`,
  );
});

test("別の PC から届いた文は、送った PC の名前ごと溜まる", async () => {
  const dir = abs(tempDir());
  const id = agent.newID();
  const want = timelinetest.event({ kind: "message", at: new Date(0), role: "user", text: "やあ", via: "居間の PC" });
  await open(dir).outbox().push(id, want);
  expect(await open(dir).outbox().list(id)).toEqual([want]);
});

test("リードへの写しは、開き直したあとも、別の PC から届いた印で流れる", async () => {
  const dir = abs(tempDir());
  const id = agent.newID();
  const copy = { kind: "message", at: new Date(0), role: "user", to: "api", text: "やあ", via: "居間の PC" } as const;
  await open(dir).outbox().push(id, timelinetest.event(copy));
  const [got] = await open(dir).outbox().list(id);
  expect(got && timeline.prompt(got)).toBe("［別の PC の利用者 → api］やあ");
});
