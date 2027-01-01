import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { Manager } from "../app/session/manager";
import * as fspath from "../domain/fspath/fspath";
import * as filestore from "../infra/filestore/filestore";
import type { RemoteTimelineView } from "../rpc/views";
import * as timelinetest from "../timelinetest/timelinetest";
import {
  agentName,
  agentTitle,
  cannotListen,
  connected,
  dirs,
  memory,
  type Net,
  type PC,
  pcs,
  real,
  type Seeded,
  snapshot,
  title,
} from "./remotehelpers.test";

// 2 台分を compose で組み立て、相手の会話を読む要求を確かめる。
// 会話を渡し始める前の版なので、compose の既定の値では 1 文字も渡らないことも確かめる。

const both = ["tasks", "timeline"] as const;

const conflict = (message: string) => ({
  ok: false as const,
  error: { code: "conflict" as const, message: `いまの状態ではできません: ${message}` },
});
const unsupported = conflict("相手の tsumugi では使えません");

let logs: Mock<(...args: unknown[]) => void>[] = [];

beforeEach(() => {
  logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    spyOn(console, m).mockImplementation(() => {}),
  );
});

afterEach(async () => {
  for (const pc of pcs.splice(0)) {
    await pc.c.shutdown.run();
    await pc.c.refreshed;
  }
  for (const s of logs) s.mockRestore();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// 会話に入れる目印
const said = (label: string) => `said-marker-${label}`;
const commanded = (label: string) => `command-marker-${label}`;
const added = (label: string) => `added-marker-${label}`;
const markers = (label: string) => [said(label), commanded(label), added(label)];

const leadOf = (t: Seeded["shown"]) => t.members()[0]?.id.toString() ?? "";

// 両方の置き場所のリードに、発言と道具の記録を書く。
async function talked(sa: Seeded, sb: Seeded): Promise<void> {
  for (const [label, s] of [
    ["a", sa],
    ["b", sb],
  ] as const) {
    const { store } = filestore.open(fspath.newAbs(s.dir));
    const lead = s.shown.members()[0];
    if (lead === undefined) throw new Error("エージェントがいません");
    await store.timeline().appendAll(lead.id, [
      timelinetest.event({ kind: "message", role: "assistant", text: said(label) }),
      timelinetest.event({
        kind: "tool_use",
        toolUseID: "t1",
        toolName: "Bash",
        input: { command: commanded(label) },
      }),
    ]);
  }
}

async function read(pc: PC, peerId: string, agentId: string): Promise<RemoteTimelineView> {
  const got = await pc.c.handlers.remoteTimeline({ peerId, agentId });
  if (!got.ok) throw new Error(got.error.message);
  return got.value;
}

function flows(open: () => Promise<Net>) {
  test("会話が読め、増えると知らせが届いて取り直せ、切ると読めない。届いた会話は、知らせにもログにもファイルにも出ない", async () => {
    const n = await open();
    const { a, b, sa, sb, aId, bId } = await connected(n, { a: both, b: both }, talked);
    expect((await b.status()).peers[0]?.canReadTimeline).toBe(true);

    const first = await read(b, aId, leadOf(sa.shown));
    expect(first.omitted).toBe(0);
    expect(first.items.map((i) => i.kind)).toEqual(["message", "work"]);
    expect(first.items[0]?.text).toBe(said("a"));
    expect(first.items[1]?.tools[0]?.input).toBe(commanded("a"));
    expect(JSON.stringify(await read(a, bId, leadOf(sb.shown)))).toContain(said("b"));

    // アーカイブ済みは読めない
    expect(await b.c.handlers.remoteTimeline({ peerId: aId, agentId: leadOf(sa.archived) })).toEqual(
      conflict("相手の PC にこのタスクはありません"),
    );
    await read(b, aId, leadOf(sa.shown));

    const seen = b.timelineChanged.length;
    expect(await a.c.handlers.send({ agentId: leadOf(sa.shown), text: added("a"), attachments: [] })).toMatchObject({
      ok: true,
    });
    await b.messages.until("相手の会話の変化", () => b.timelineChanged.length > seen);
    expect(b.timelineChanged.slice(seen)).toContainEqual({ peerId: aId, agentId: leadOf(sa.shown) });
    expect(JSON.stringify(await read(b, aId, leadOf(sa.shown)))).toContain(added("a"));

    await a.c.handlers.setRemote({ on: false });
    await b.until((v) => v.peers[0]?.connected === false);
    expect((await b.status()).peers[0]?.canReadTimeline).toBe(false);
    expect(await b.c.handlers.remoteTimeline({ peerId: aId, agentId: leadOf(sa.shown) })).toEqual(
      conflict("相手の PC とつながっていません"),
    );

    const logged = logs.flatMap((s) => s.mock.calls).map((call) => Bun.inspect(call));
    for (const text of [...logged, ...a.payloads, ...b.payloads]) {
      for (const m of [...markers("a"), ...markers("b")]) expect(text).not.toContain(m);
    }
    for (const [pc, other] of [
      [a, "b"],
      [b, "a"],
    ] as const) {
      const files = [...snapshot(pc.dir).files.values(), ...snapshot(pc.keyDir).files.values()];
      for (const text of files) {
        for (const m of markers(other)) expect(text).not.toContain(m);
      }
    }
  }, 20_000);
}

describe("偽の Transport", () => {
  flows(memory);

  // 渡さない文字列。エージェントの名前と表示名も、会話を渡し始めるまでは出さない
  const hidden = ["a", "b"].flatMap((l) => [...markers(l), agentName(l), agentTitle(l)]);
  const parsed = (lines: readonly string[]) => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  const hello = (lines: readonly string[]) => parsed(lines).find((m) => m["type"] === "hello")?.["operations"];

  test("既定の組み立てでは、会話を頼まず、頼まれても unsupported だけを返し、変化も知らせない", async () => {
    const reads = spyOn(Manager.prototype, "timeline");
    try {
      const { a, b, sa, sb, aId, bId, lines, fromA, fromB, wire } = await connected(await memory(), {}, talked);

      expect(hello(fromA.sent)).toEqual(["tasks"]);
      expect(hello(fromB.sent)).toEqual(["tasks"]);
      for (const pc of [a, b]) expect((await pc.status()).peers[0]?.canReadTimeline).toBe(false);
      expect((await b.c.handlers.remoteTasks({ peerId: aId })).ok).toBe(true);
      expect(await b.c.handlers.remoteTimeline({ peerId: aId, agentId: leadOf(sa.shown) })).toEqual(unsupported);
      expect(await a.c.handlers.remoteTimeline({ peerId: bId, agentId: leadOf(sb.shown) })).toEqual(unsupported);
      expect(parsed(lines).filter((m) => m["operation"] === "timeline")).toEqual([]);

      // 画面を通さずに、相手が生の頼みを送る
      const start = fromA.sent.length;
      const answers = () =>
        parsed(fromA.sent.slice(start)).filter((m) => m["type"] === "response" || m["type"] === "refused");
      fromB.conns
        .at(-1)
        ?.send(JSON.stringify({ type: "request", id: 99, operation: "timeline", agent: leadOf(sa.shown) }));
      await wire.until("生の頼みへの返事", () => answers().length > 0);

      const events = () => a.sent.filter((name) => name === "agentEvent").length;
      const before = events();
      expect(await a.c.handlers.send({ agentId: leadOf(sa.shown), text: added("a"), attachments: [] })).toMatchObject({
        ok: true,
      });
      await a.messages.until("会話の記録の追加", () => events() > before);
      // 知らせは 1 秒ぶんをまとめて送る。記録が増えたあとに出た一覧の知らせを 1 通待ち、もう一度変化を起こして次の 1 通を待つ。
      // 次の 1 通のタイマーは記録の追加より後に始まるので、会話の知らせがあればそれより先に出ている
      const tasksChanges = () =>
        parsed(fromA.sent).filter((m) => m["type"] === "changed" && m["operation"] === "tasks").length;
      for (const renamed of ["改名 1", "改名 2"]) {
        const count = tasksChanges();
        expect(await a.c.handlers.renameTask({ taskId: sa.shown.id.toString(), title: renamed })).toMatchObject({
          ok: true,
        });
        await wire.until("一覧の知らせ", () => tasksChanges() > count);
      }

      expect(answers()).toEqual([{ type: "refused", id: 99, reason: "unsupported" }]);
      const changed = parsed(lines).filter((m) => m["type"] === "changed");
      expect(changed.map((m) => m["operation"])).not.toContain("timeline");
      expect(reads).not.toHaveBeenCalled();

      // 送った行を拾えている
      expect(lines.join("\n")).toContain(title("a"));
      for (const m of hidden) expect(lines.join("\n")).not.toContain(m);
    } finally {
      reads.mockRestore();
    }
  }, 20_000);

  test("会話の操作を持つ版とつないでも、既定の側は会話を頼まず、どちらからも読めない", async () => {
    const { a, b, sa, sb, aId, bId, lines, fromA, fromB } = await connected(await memory(), { b: both }, talked);

    expect(hello(fromA.sent)).toEqual(["tasks"]);
    expect(hello(fromB.sent)).toEqual(["tasks", "timeline"]);
    for (const pc of [a, b]) expect((await pc.status()).peers[0]?.canReadTimeline).toBe(false);
    expect((await a.c.handlers.remoteTasks({ peerId: bId })).ok).toBe(true);
    expect((await b.c.handlers.remoteTasks({ peerId: aId })).ok).toBe(true);
    expect(await a.c.handlers.remoteTimeline({ peerId: bId, agentId: leadOf(sb.shown) })).toEqual(unsupported);
    expect(await b.c.handlers.remoteTimeline({ peerId: aId, agentId: leadOf(sa.shown) })).toEqual(unsupported);

    expect(parsed(lines).filter((m) => m["operation"] === "timeline")).toEqual([]);
    for (const m of hidden) expect(lines.join("\n")).not.toContain(m);
  }, 20_000);
});

describe.skipIf(cannotListen)("本物の Tls", () => {
  flows(real);
});
