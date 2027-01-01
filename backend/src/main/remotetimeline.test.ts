import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import type { Conn } from "../app/remote/transport";
import { Manager } from "../app/session/manager";
import * as fspath from "../domain/fspath/fspath";
import * as filestore from "../infra/filestore/filestore";
import type { RemoteTimelineView } from "../rpc/views";
import * as timelinetest from "../timelinetest/timelinetest";
import {
  cannotListen,
  boot,
  connected,
  dirs,
  issue,
  memory,
  type Net,
  type PC,
  pcs,
  real,
  recording,
  type Seeded,
  seeded,
  snapshot,
  title,
} from "./remotehelpers.test";

// 2 台分を compose で組み立て、相手の会話を読む要求を確かめる。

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
const archivedSaid = (label: string) => `archived-marker-${label}`;
const parsed = (lines: readonly string[]) => lines.map((l) => JSON.parse(l) as Record<string, unknown>);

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
    await store
      .timeline()
      .appendAll(s.archived.members()[0]?.id ?? lead.id, [
        timelinetest.event({ kind: "message", role: "assistant", text: archivedSaid(label) }),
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
    // 操作を渡さず、compose の既定の値で組み立てる
    const { a, b, sa, sb, aId, bId, lines } = await connected(n, {}, talked);
    expect(parsed(lines).filter((m) => m["type"] === "hello")).toMatchObject([
      { operations: ["tasks", "timeline"] },
      { operations: ["tasks", "timeline"] },
    ]);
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
    expect(lines.join("\n")).not.toContain(archivedSaid("a"));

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

  const everything = ["a", "b"].flatMap((l) => [...markers(l), archivedSaid(l)]);
  const silent = (lines: readonly string[]) => {
    for (const m of everything) expect(lines.join("\n")).not.toContain(m);
  };

  test("許可する前、断ったとき、取り消したあと、オフのとき、切断のあとは、会話を送らず、記録も読まない", async () => {
    const reads = spyOn(Manager.prototype, "timeline");
    try {
      const n = await memory();
      const [sa, sb] = [await seeded("a"), await seeded("b")];
      await talked(sa, sb);
      const lines: string[] = [];
      let joinerConn: Conn | undefined;
      const a = await boot(
        sa.dir,
        recording(n.a, (line) => lines.push(line)),
      );
      const b = await boot(
        sb.dir,
        recording(n.b, (line, conn) => {
          lines.push(line);
          joinerConn = conn;
        }),
      );
      const lead = leadOf(sa.shown);
      const request = (id: number) => JSON.stringify({ type: "request", id, operation: "timeline", agent: lead });
      // 記録を増やし、手元の画面に届くまで待つ
      const talk = async () => {
        const events = () => a.sent.filter((name) => name === "agentEvent").length;
        const before = events();
        expect(await a.c.handlers.send({ agentId: lead, text: added("a"), attachments: [] })).toMatchObject({
          ok: true,
        });
        await a.messages.until("会話の記録の追加", () => events() > before);
      };
      const ask = async (code: string) => {
        const connecting = b.c.handlers.connectRemote({ address: n.address, code });
        const id = (await a.until((v) => v.request !== null)).request?.id ?? "";
        // 画面を通さずに、許可の前に相手が生の頼みを送る
        joinerConn?.send(request(99));
        return { id, connecting };
      };

      const denied = await ask((await issue(a)).code);
      await talk();
      expect(await a.c.handlers.rejectRemote({ id: denied.id })).toMatchObject({ ok: true });
      expect(await denied.connecting).toMatchObject({ ok: false });
      expect(reads).not.toHaveBeenCalled();
      silent(lines);

      const approved = await ask((await issue(a)).code);
      await talk();
      expect(reads).not.toHaveBeenCalled();
      silent(lines);
      expect(await a.c.handlers.approveRemote({ id: approved.id })).toMatchObject({ ok: true });
      expect(await approved.connecting).toMatchObject({ ok: true });
      const aId = (await b.status()).peers[0]?.id ?? "";
      const bId = (await a.status()).peers[0]?.id ?? "";

      // 読めることを確かめてから、cut のあとに 1 行も出ないことと、記録を読まないことを確かめる
      const afterCut = async (cut: () => Promise<unknown>) => {
        expect(JSON.stringify(await read(b, aId, lead))).toContain(said("a"));
        await cut();
        for (const pc of [a, b]) await pc.until((v) => v.peers.every((p) => !p.connected));
        const start = lines.length;
        reads.mockClear();
        joinerConn?.send(request(100));
        await talk();
        expect(await b.c.handlers.remoteTimeline({ peerId: aId, agentId: lead })).toMatchObject({ ok: false });
        expect(reads).not.toHaveBeenCalled();
        silent(lines.slice(start));
      };
      const reconnected = async () => {
        for (const pc of [a, b]) await pc.until((v) => v.peers[0]?.connected === true);
      };

      // 切断
      await afterCut(() => b.c.handlers.setRemote({ on: false }));
      await b.c.handlers.setRemote({ on: true });
      await reconnected();

      // この PC がオフ
      await afterCut(() => a.c.handlers.setRemote({ on: false }));
      await a.c.handlers.setRemote({ on: true });
      await reconnected();

      // 取り消し
      await afterCut(() => a.c.handlers.revokeRemote({ id: bId }));
    } finally {
      reads.mockRestore();
    }
  }, 30_000);

  // 一覧だけを扱う版(3-1 と 3-2a)の相手は、既定の値の代わりに操作を渡してまねる
  test("一覧だけを扱う版の相手とは、一覧は読め、会話は頼まず、頼まれもしない", async () => {
    const reads = spyOn(Manager.prototype, "timeline");
    try {
      const older = ["tasks"] as const;
      const { a, b, sa, sb, aId, bId, lines } = await connected(await memory(), { b: older }, talked);
      for (const pc of [a, b]) expect((await pc.status()).peers[0]?.canReadTimeline).toBe(false);
      expect((await a.c.handlers.remoteTasks({ peerId: bId })).ok).toBe(true);
      expect((await b.c.handlers.remoteTasks({ peerId: aId })).ok).toBe(true);
      expect(await a.c.handlers.remoteTimeline({ peerId: bId, agentId: leadOf(sb.shown) })).toEqual(unsupported);
      expect(await b.c.handlers.remoteTimeline({ peerId: aId, agentId: leadOf(sa.shown) })).toEqual(unsupported);

      expect(parsed(lines).filter((m) => m["operation"] === "timeline")).toEqual([]);
      expect(reads).not.toHaveBeenCalled();
      // 送った行を拾えている
      expect(lines.join("\n")).toContain(title("a"));
      silent(lines);
    } finally {
      reads.mockRestore();
    }
  }, 20_000);
});

describe.skipIf(cannotListen)("本物の Tls", () => {
  flows(real);
});
