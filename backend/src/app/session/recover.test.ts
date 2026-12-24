import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as timeline from "../../domain/timeline/timeline";
import { settle } from "../apptest/settle";
import {
  deliver,
  events,
  fromEvent,
  lose,
  newEnv,
  now,
  queued,
  saved,
  send,
  waitFor,
  waitStarts,
  waitStatus,
} from "./helpers.test";

// セッションの記録が消えていたら、新しいセッションを始め、要約のあとに、読まれなかったメッセージを順に送り直す。
describe("TestLostSessionRestartsWithRecap", () => {
  test("LostSessionRestartsWithRecap", async () => {
    const e = newEnv("gone");
    const old = new timeline.Event({
      kind: timeline.kindMessage,
      at: new Date(now.getTime() - 60 * 60 * 1000),
      role: timeline.roleUser,
      text: "昔の依頼",
    });
    await e.tl.append(e.id, old);
    await deliver(e, fromEvent("orchestrator", "指示A"));
    await send(e, "依頼B");
    lose(e);
    await waitStarts(e, 2);
    await waitFor(e, "resent", () => e.cli.last().sent().length === 3);

    expect(e.cli.starts()[1]!.resume.isZero()).toBe(true);
    const sent = e.cli.last().sent();
    expect(sent[0]!.startsWith("［tsumugi アプリより］")).toBe(true);
    expect(sent[0]).toContain("昔の依頼");
    expect(sent[0]).not.toContain("指示A");
    expect(sent[0]).not.toContain("依頼B");
    expect(sent.slice(1)).toEqual(["［orchestrator より］指示A", "依頼B"]);
    await waitFor(e, "queue flushed", async () => (await queued(e)).length === 0);
    // 会話に残るのは知らせ 1 件だけ。エラーも、メッセージの 2 つ目も出さない
    expect((await events(e)).map((ev) => ev.text)).toEqual(["昔の依頼", "指示A", "依頼B", timeline.sessionRestarted]);
  });
});

// CLI が始まったあとに読まれたメッセージは、あとで終わっても送り直さない。
describe("TestExitAfterSessionStartedDoesNotResend", () => {
  test("ExitAfterSessionStartedDoesNotResend", async () => {
    const e = newEnv("s1");
    await send(e, "hello");
    const p = e.cli.last();
    p.emit(new timeline.Event({ kind: timeline.kindSession, at: now, sessionID: "s1" }));
    p.close();
    await waitStatus(e, agent.statusStopped);
    await send(e, "again");
    expect(e.cli.last().sent()).toEqual(["again"]);
  });
});

// アプリを閉じている途中なら起こさず、溜めておく。
describe("TestLostSessionWhileShuttingDownKeepsQueue", () => {
  test("LostSessionWhileShuttingDownKeepsQueue", async () => {
    const e = newEnv("gone");
    await send(e, "hello");
    e.cli.last().emit(new timeline.Event({ kind: timeline.kindSessionLost, at: now }));
    await e.m.stopAll();
    await waitFor(e, "queued", async () => (await queued(e)).length === 2);
    // Go は 20 ミリ秒待って起動が増えないのを見る。ここでは始め直しの知らせが記録されるのを待ち、
    // 残りの仕事(閉じている途中なので起動しない)を流し切ってから見る
    await e.rec.waitFor(
      (ev) => ev.type === "AgentEventAppended" && ev.event.text === timeline.sessionRestarted,
      5000,
    );
    await settle();
    expect(e.cli.starts().length).toBe(1);
    // 消えたセッションの ID が残っていない
    expect((await saved(e)).session().ok).toBe(false);
  });
});

// 起動できなかったメッセージは会話に残さない(入力欄に残るので、送り直すと 2 つ並ぶ)。
describe("TestSendDoesNotRecordWhenStartFails", () => {
  test("SendDoesNotRecordWhenStartFails", async () => {
    const e = newEnv("s1");
    const boom = new Error("no claude");
    e.cli.failStart(boom);
    await expect(e.m.send(e.id, "hello")).rejects.toBe(boom);
    expect(await events(e)).toEqual([]);
    e.cli.failStart(undefined);
    await send(e, "hello");
    expect((await events(e)).length).toBe(1);
  });
});
