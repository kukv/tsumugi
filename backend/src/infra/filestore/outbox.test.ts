import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as timeline from "../../domain/timeline/timeline";
import { abs, open, setup, tempDir } from "./helpers.test";

setup();

describe("TestOutboxSurvivesReopen", () => {
  test("OutboxSurvivesReopen", async () => {
    const dir = abs(tempDir());
    const id = agent.newID();
    const at = Date.UTC(2026, 11, 21, 1, 2, 3);
    const want = [
      new timeline.Event({
        kind: timeline.kindMessage,
        at: new Date(at),
        role: timeline.roleUser,
        text: "一つ目",
        from: timeline.fromLead,
      }),
      new timeline.Event({
        kind: timeline.kindMessage,
        at: new Date(at + 1000),
        role: timeline.roleUser,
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
    const ev = new timeline.Event({ kind: timeline.kindMessage, at: new Date(), role: timeline.roleUser, text: "x" });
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
      new timeline.Event({
        kind: timeline.kindMessage,
        at: new Date(Date.UTC(2026, 11, 21, 1, 2, 3)),
        role: timeline.roleUser,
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
      new timeline.Event({
        kind: timeline.kindMessage,
        at: new Date(Date.UTC(2026, 11, 21, 1, 2, 3)),
        role: timeline.roleUser,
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
