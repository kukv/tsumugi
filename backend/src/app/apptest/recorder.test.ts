import { describe, expect, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import * as task from "../../domain/task/task";
import type { AgentStatusChanged, Event } from "../events";
import { Recorder } from "./recorder";

const changed = (): Event => ({ type: "TaskChanged", task: task.newID() });
const status = (s: agent.Status): AgentStatusChanged => ({
  type: "AgentStatusChanged",
  agent: agent.newID(),
  status: s,
});

// Recorder の events が受け取った順と中身を保つことと、waitFor が届いた・これから届くイベントを待ち、上限で投げることを確かめる。
describe("Recorder", () => {
  test("events は受け取った順に返し、返した配列を変えても中身は変わらない", () => {
    const r = new Recorder();
    const a = changed();
    const b = status(agent.statusIdle);
    r.publish(a);
    r.publish(b);
    const got = r.events();
    expect(got).toEqual([a, b]);
    got.pop();
    expect(r.events()).toEqual([a, b]);
  });

  test("waitFor はもう届いたイベントからも探し、最初に合うものを返す", async () => {
    const r = new Recorder();
    const first = status(agent.statusWorking);
    r.publish(changed());
    r.publish(first);
    r.publish(status(agent.statusWorking));
    expect(await r.waitFor((e) => e.type === "AgentStatusChanged", 1000)).toBe(first);
  });

  test("waitFor はあとから届いたイベントで決まる", async () => {
    const r = new Recorder();
    const want = status(agent.statusIdle);
    const waiting = r.waitFor((e) => e.type === "AgentStatusChanged" && agent.isIdle(e.status), 1000);
    r.publish(status(agent.statusWorking));
    r.publish(want);
    expect(await waiting).toBe(want);
  });

  test("waitFor は上限までに合うものが来なければ、届いたものを添えて投げる", async () => {
    const r = new Recorder();
    r.publish(changed());
    await expect(r.waitFor((e) => e.type === "AgentEventAppended", 10)).rejects.toThrow(
      "10 ミリ秒待っても、条件に合うイベントが届きませんでした(届いたもの: TaskChanged)",
    );
  });

  test("pred が投げたら、発行した側には投げず、その待ちだけが投げる", async () => {
    const r = new Recorder();
    const bad = new Error("pred");
    const failing = r.waitFor(() => {
      throw bad;
    }, 1000);
    const want = changed();
    const ok = r.waitFor((e): boolean => e.type === "TaskChanged", 1000);
    expect(() => r.publish(want)).not.toThrow();
    await expect(failing).rejects.toBe(bad);
    expect(await ok).toBe(want);
    // もう届いたものを探すときに投げても、同じく投げる
    await expect(
      r.waitFor(() => {
        throw bad;
      }, 1000),
    ).rejects.toBe(bad);
  });
});
