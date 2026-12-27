import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as timeline from "../../domain/timeline/timeline";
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
    expect(starts[0].resume.toString()).toBe("s1");
    expect(e.cli.last().sent()).toEqual(["［orchestrator より］本文"]);
    const evs = await events(e);
    expect(evs.length).toBe(1);
    expect(evs[0].from).toBe("orchestrator");
    expect(evs[0].text).toBe("本文");
    expect(timeline.isUser(evs[0].role)).toBe(true);
    expect(await queued(e)).toEqual([]);
    expect(agent.isWorking(e.m.status(e.id))).toBe(true);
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
    await waitStatus(e, agent.statusWaiting);

    await deliver(e, fromEvent("orchestrator", "途中の指示"));
    expect(p.sent()).toEqual(["push", "［orchestrator より］途中の指示"]);
    // 許可確認はまだ待っているので、返事待ちのまま
    expect(agent.isWaiting(e.m.status(e.id))).toBe(true);

    await e.m.respondPermission(e.id, "r1", true);
    expect(agent.isWorking(e.m.status(e.id))).toBe(true);
  });
});

describe("TestRetiredRefusesDeliver", () => {
  test("RetiredRefusesDeliver", async () => {
    const e = newEnv("s1");
    await send(e, "hello");
    const p = e.cli.last();

    await e.m.retire(e.id);
    expect(p.stops()).toBe(1);
    expect(agent.isStopped(e.m.status(e.id))).toBe(true);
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
      p.emit(new timeline.Event({ kind: timeline.kindSession, at: now, sessionID: sids[i] }));
    });

    await waitFor(e, "both sessions saved", async () => {
      const saved = await e.store.findByAgent(e.id);
      return ids.every((id, i) => {
        const sid = saved.agent(id).session();
        return sid.ok && sid.value.toString() === sids[i];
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
    await waitStatus(e, agent.statusWaiting);
    p.emit(cancelEvent("r1"));
    p.emit(turnEnd());
    await waitStatus(e, agent.statusIdle);

    await send(e, "続けて");
    expect(agent.isWorking(e.m.status(e.id))).toBe(true);
  });
});

// 停止中のエージェントには、起こさずに記録して溜める。溜めた分は次に起動したときに先に流れる。
// 閉じている途中なら、記録も溜め置きもせずに断る。
describe("TestEnqueueDoesNotStart", () => {
  test("EnqueueDoesNotStart", async () => {
    const e = newEnv("s1");
    await e.m.enqueue(e.id, fromEvent(timeline.fromApp, "知らせ"));
    expect(e.cli.starts().length).toBe(0);
    expect(agent.isStopped(e.m.status(e.id))).toBe(true);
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
