import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as task from "../../domain/task/task";
import * as timeline from "../../domain/timeline/timeline";
import * as timelinetest from "../../timelinetest/timelinetest";
import { isQueued, QueuedError } from "./errors";
import {
  cancelEvent,
  deliver,
  describeEvents,
  events,
  fromEvent,
  newEnv,
  newEnvWith,
  newTask,
  now,
  permissionEvent,
  queued,
  send,
  turnEnd,
  waitFor,
  waitStatus,
} from "./helpers.test";
import type * as sessiontest from "./sessiontest/fake";

describe("TestDeliverStartsStoppedAgent", () => {
  test("DeliverStartsStoppedAgent", async () => {
    const e = newEnv("s1");
    await deliver(e, fromEvent("orchestrator", "本文"));

    const starts = e.cli.starts();
    expect(starts.length).toBe(1);
    expect(starts[0].resume?.toString()).toBe("s1");
    expect(e.cli.last().sent()).toEqual(["［orchestrator より］本文"]);
    const evs = await events(e);
    expect(evs.length).toBe(1);
    expect(evs[0].from).toBe("orchestrator");
    expect(evs[0].text).toBe("本文");
    expect(evs[0].role === "user").toBe(true);
    expect(await queued(e)).toEqual([]);
    expect(e.m.status(e.id) === "working").toBe(true);
  });
});

describe("TestSendFlushesQueuedFirst", () => {
  test("SendFlushesQueuedFirst", async () => {
    const e = newEnv("s1");
    // アプリを閉じる前に溜まっていた分(時系列には届いたときに記録済み)
    await e.box.push(e.id, fromEvent("orchestrator", "溜まっていた"));
    await send(e, "hello");

    expect(e.cli.last().sent()).toEqual(["［orchestrator より］溜まっていた", "hello"]);
    expect(await queued(e)).toEqual([]);
    expect((await events(e)).map((ev) => ev.text)).toEqual(["hello"]);
  });
});

describe("TestDeliverKeepsQueueWhenSendFails", () => {
  test("DeliverKeepsQueueWhenSendFails", async () => {
    const e = newEnv("s1");
    await send(e, "hello");
    const p = e.cli.last();
    const boom = new Error("broken pipe");
    p.failSend(0, boom);

    const err = await e.m.deliver(e.id, fromEvent("orchestrator", "届かない")).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(QueuedError);
    expect(isQueued(err)).toBe(true);
    expect((err as Error).cause).toBe(boom);
    expect((err as Error).message).toBe("受け付けて溜めてあります。次に起動したときに届きます: broken pipe");
    expect((await queued(e)).map((ev) => ev.text)).toEqual(["届かない"]);

    // 送れるようになったら、次に送るときに先に流れる
    p.failSend(0, undefined);
    await send(e, "again");
    expect(p.sent()).toEqual(["hello", "［orchestrator より］届かない", "again"]);
    expect(await queued(e)).toEqual([]);
  });
});

describe("TestFlushStopsAtFailure", () => {
  test("FlushStopsAtFailure", async () => {
    const e = newEnv("s1");
    await send(e, "hello");
    const p = e.cli.last();
    for (const text of ["一つ目", "二つ目", "三つ目"]) {
      await e.box.push(e.id, fromEvent("orchestrator", text));
    }
    const boom = new Error("broken pipe");
    p.failSend(1, boom);

    await expect(e.m.send(e.id, "next", [])).rejects.toBe(boom);
    expect(p.sent()).toEqual(["hello", "［orchestrator より］一つ目"]);
    // 送れた 1 件だけ外し、送れなかった分から後ろは溜めたまま
    expect((await queued(e)).map((ev) => ev.text)).toEqual(["二つ目", "三つ目"]);
  });
});

describe("TestDeliverWhileWaitingKeepsWaiting", () => {
  test("DeliverWhileWaitingKeepsWaiting", async () => {
    const e = newEnv("s1");
    await send(e, "push");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");

    await deliver(e, fromEvent("orchestrator", "途中の指示"));
    expect(p.sent()).toEqual(["push", "［orchestrator より］途中の指示"]);
    // 許可確認はまだ待っているので、返事待ちのまま
    expect(e.m.status(e.id) === "waiting").toBe(true);

    await e.m.respondPermission(e.id, "r1", true);
    expect(e.m.status(e.id) === "working").toBe(true);
  });
});

describe("retireIdle", () => {
  test("作業中は止めずに false を返し、手が空いてからは止めて断る。戻すと同じセッションの続きから起動する", async () => {
    const e = newEnv("s1");
    await send(e, "hello");
    const p = e.cli.last();
    expect(await e.m.retireIdle(e.id)).toBe(false);
    expect(p.stops()).toBe(0);

    p.emit(turnEnd());
    await waitStatus(e, "idle");
    expect(await e.m.retireIdle(e.id)).toBe(true);
    expect(p.stops()).toBe(1);
    await expect(e.m.send(e.id, "閉じたあと", [])).rejects.toBeInstanceOf(ConflictError);

    await e.m.reinstate(e.id);
    await send(e, "続き");
    expect(e.cli.starts().map((o) => o.resume?.toString())).toEqual(["s1", "s1"]);
  });

  test("閉じたと保存されたエージェントには、アプリを開き直したあとも送れず、何も記録しない", async () => {
    const tk = newTask("tsumugi", "s1");
    const [a] = tk.agents;
    if (a === undefined) throw new Error("エージェントがいない");
    const e = newEnvWith(task.closeAgent(tk, a.id, new Date("2027-01-02T03:04:05.000Z")));
    await expect(e.m.send(e.id, "閉じたあと", [])).rejects.toBeInstanceOf(ConflictError);
    await expect(e.m.deliver(e.id, fromEvent("lead", "閉じたあと"))).rejects.toBeInstanceOf(ConflictError);
    expect(e.cli.starts()).toEqual([]);
    expect(await events(e)).toEqual([]);
  });
});

describe("TestRetiredRefusesDeliver", () => {
  test("RetiredRefusesDeliver", async () => {
    const e = newEnv("s1");
    await send(e, "hello");
    const p = e.cli.last();

    await e.m.retire(e.id);
    expect(p.stops()).toBe(1);
    expect(e.m.status(e.id) === "stopped").toBe(true);
    const err = await e.m.deliver(e.id, fromEvent("orchestrator", "閉じる途中")).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ConflictError);
    expect(isQueued(err)).toBe(false);
    await expect(e.m.send(e.id, "閉じる途中", [])).rejects.toBeInstanceOf(ConflictError);
    expect(e.cli.starts().length).toBe(1);
    // 断ったものは記録も溜め置きもしない
    expect((await events(e)).length).toBe(1);
    expect(await queued(e)).toEqual([]);

    await e.m.reinstate(e.id);
    await deliver(e, fromEvent("orchestrator", "戻った"));
    expect(e.cli.starts().length).toBe(2);
    expect(e.cli.last().sent()).toEqual(["［orchestrator より］戻った"]);
  });
});

describe("TestConcurrentSessionsKeepBoth", () => {
  test("ConcurrentSessionsKeepBoth", async () => {
    const base = newTask("tsumugi", "");
    const other = newTask("harbor", "").agents[0];
    const tk = base.with({ agents: [...base.agents, other] });
    const e = newEnvWith(tk);

    const ids = [e.id, other.id];
    const sids = ["s-a", "s-b"];
    const procs: sessiontest.Process[] = [];
    for (const id of ids) {
      await e.m.send(id, "hello", []);
      procs.push(e.cli.last());
    }

    procs.forEach((p, i) => {
      p.emit(timelinetest.event({ kind: "session", at: now, sessionID: sids[i] }));
    });

    await waitFor(e, "both sessions saved", async () => {
      const saved = await e.store.findByAgent(e.id);
      return ids.every((id, i) => {
        const sid = saved.agent(id).session();
        return sid?.toString() === sids[i];
      });
    });
  });
});

// 中断すると、CLI は確認を取り下げてからターンを終える。待ちは残らないので、次に送ったら作業中になる。
describe("TestSendAfterInterruptedPermissionGoesWorking", () => {
  test("SendAfterInterruptedPermissionGoesWorking", async () => {
    const e = newEnv("s1");
    await send(e, "push");
    const p = e.cli.last();
    p.emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");
    p.emit(cancelEvent("r1"));
    p.emit(turnEnd());
    await waitStatus(e, "idle");

    await send(e, "続けて");
    expect(e.m.status(e.id) === "working").toBe(true);
  });
});

// 停止中のエージェントには、起こさずに記録して溜める。溜めた分は次に起動したときに先に流れる。
// 閉じている途中なら、記録も溜め置きもせずに断る。
describe("TestEnqueueDoesNotStart", () => {
  test("EnqueueDoesNotStart", async () => {
    const e = newEnv("s1");
    await e.m.enqueue(e.id, fromEvent(timeline.fromApp, "知らせ"));
    expect(e.cli.starts().length).toBe(0);
    expect(e.m.status(e.id) === "stopped").toBe(true);
    const evs = await events(e);
    expect(evs.length).toBe(1);
    expect(evs[0].from).toBe(timeline.fromApp);
    expect(evs[0].text).toBe("知らせ");
    expect((await queued(e)).map((ev) => ev.text)).toEqual(["知らせ"]);
    // 保存した記録は画面に知らせる(状態は変えないので、状態の発行は無い)
    expect(describeEvents(e.rec.events())).toEqual(["event:message"]);

    await send(e, "hello");
    expect(e.cli.last().sent()).toEqual(["［tsumugi アプリより］知らせ", "hello"]);
    expect(await queued(e)).toEqual([]);

    // 閉じている途中
    const r = newEnv("s1");
    await r.m.retire(r.id);
    await expect(r.m.enqueue(r.id, fromEvent(timeline.fromApp, "知らせ"))).rejects.toBeInstanceOf(ConflictError);
    expect(await events(r)).toEqual([]);
    expect(await queued(r)).toEqual([]);

    // どのタスクにもいないエージェント
    await expect(r.m.enqueue(agent.newID(), fromEvent(timeline.fromApp, "知らせ"))).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
