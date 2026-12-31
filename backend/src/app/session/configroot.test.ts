import { describe, expect, test } from "bun:test";
import * as timelinetest from "../../timelinetest/timelinetest";
import { newEnv, now, send, waitFor, waitStatus } from "./helpers.test";

describe("起動の前の、設定の写しの用意", () => {
  test("エージェントは指定を組む前に 1 回用意し、動いているあいだは用意しない", async () => {
    const e = newEnv("");
    await send(e, "直して");
    await send(e, "続けて");
    expect(e.roots.calls).toEqual([`prepare ${e.id.toString()}`, `spec ${e.id.toString()}`]);
  });

  test("リードでは用意しない", async () => {
    const e = newEnv("");
    const lead = (await e.store.findByAgent(e.id)).lead;
    if (lead === undefined) throw new Error("リードがいない");
    await e.m.send(lead.id, "直して", []);
    expect(e.roots.calls).toEqual([`spec ${lead.id.toString()}`]);
  });

  test("用意に失敗したら起動せず stopped に戻し、投げたものをそのまま返す", async () => {
    const e = newEnv("");
    const boom = new Error("boom");
    e.roots.err = boom;
    await expect(send(e, "直して")).rejects.toBe(boom);
    expect(e.cli.starts()).toEqual([]);
    expect(e.m.status(e.id)).toBe("stopped");
  });

  test("再開するときも用意する", async () => {
    const e = newEnv("sid-1");
    await send(e, "直して");
    e.cli.last().emit(timelinetest.event({ kind: "session", at: now, sessionID: "sid-1" }));
    await e.m.stop(e.id);
    await waitStatus(e, "stopped");
    await send(e, "続けて");
    await waitFor(e, "起き直し", () => e.cli.starts().length === 2);
    expect(e.roots.calls.filter((c) => c.startsWith("prepare"))).toHaveLength(2);
  });

  test("サンドボックスの範囲の送り直しでは用意しない", async () => {
    const e = newEnv("");
    e.setSandbox({ allowWrite: [], denyWrite: [], denyRead: [] });
    await send(e, "直して");
    e.roots.calls.length = 0;
    await e.m.refreshSandbox(e.id);
    expect(e.roots.calls).toEqual([`spec ${e.id.toString()}`]);
  });
});
