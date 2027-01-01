import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import * as remote from "../domain/remote/remote";
import { cannotListen, connected, dirs, memory, type Net, type PC, pcs, real, type Seeded } from "./remotehelpers.test";

// 2 台分を compose で組み立て、相手の会話に 1 通送る要求を確かめる。

const conflict = (message: string) => ({
  ok: false as const,
  error: { code: "conflict" as const, message: `いまの状態ではできません: ${message}` },
});
const invalid = { ok: false, error: { code: "validation" } };

// 製品の operations にはまだ send が無いので、テストだけが足して渡す
const sending: readonly remote.Operation[] = [...remote.operations, "send"];

const text = "sent-marker";
const sendId = "send-id-marker";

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

const leadOf = (t: Seeded["shown"]) => t.members()[0]?.id.toString() ?? "";

// pc の会話にある、送った文の発言
async function arrived(pc: PC, agentId: string) {
  const got = await pc.c.handlers.timeline({ agentId });
  if (!got.ok) throw new Error(got.error.message);
  return got.value.filter((i) => i.text === text);
}

function flows(open: () => Promise<Net>) {
  test("許可すると 1 通送れて、相手の会話に 1 つ入り、送った PC が付く。許可する前とやめたあとは送れない", async () => {
    const n = await open();
    const { a, b, sa, aId, bId, lines } = await connected(n, { a: sending, b: sending });
    const agentId = leadOf(sa.shown);
    const send = (id = sendId) => b.c.handlers.sendRemote({ peerId: aId, agentId, text, sendId: id });
    expect((await b.status()).peers[0]).toMatchObject({ canSend: true, acceptsSend: false });
    const denied = conflict("相手の PC で送信が許可されていません。相手の PC の「リモート接続」で許可してください");

    expect(await send()).toEqual(denied);
    expect(await arrived(a, agentId)).toEqual([]);

    expect(await a.c.handlers.setRemoteSend({ id: bId, allow: true })).toEqual({ ok: true, value: undefined });
    expect((await a.status()).peers[0]?.acceptsSend).toBe(true);
    // 許可は受ける側だけのもの
    expect((await b.status()).peers[0]?.acceptsSend).toBe(false);
    expect(await send()).toEqual({ ok: true, value: "sent" });
    const name = (await a.status()).peers[0]?.name;
    expect(name).toBeTruthy();
    expect(await arrived(a, agentId)).toMatchObject([{ kind: "message", role: "user", via: name, outgoing: true }]);
    // 相手の会話には名前を渡さないので、決まった文になる
    const seen = await b.c.handlers.remoteTimeline({ peerId: aId, agentId });
    if (!seen.ok) throw new Error(seen.error.message);
    expect(seen.value.items.filter((i) => i.text === text)).toMatchObject([{ via: "別の PC" }]);

    expect(await a.c.handlers.setRemoteSend({ id: bId, allow: false })).toMatchObject({ ok: true });
    expect((await a.status()).peers[0]?.acceptsSend).toBe(false);
    expect(await send("another-id")).toEqual(denied);
    expect(await arrived(a, agentId)).toHaveLength(1);

    const logged = logs.flatMap((s) => s.mock.calls).map((call) => Bun.inspect(call));
    for (const line of logged) {
      expect(line).not.toContain(text);
      expect(line).not.toContain(sendId);
    }
    expect(lines.length).toBeGreaterThan(0);
  }, 20_000);
}

describe("偽の Transport", () => {
  flows(memory);

  test("製品の operations では、許可があっても送れず、1 通も頼まない", async () => {
    const { a, b, sa, aId, bId, lines } = await connected(await memory());
    const agentId = leadOf(sa.shown);
    expect((await b.status()).peers[0]?.canSend).toBe(false);
    expect(await a.c.handlers.setRemoteSend({ id: bId, allow: true })).toMatchObject({ ok: true });

    expect(await b.c.handlers.sendRemote({ peerId: aId, agentId, text, sendId })).toEqual(
      conflict("相手の tsumugi では使えません"),
    );
    expect(lines.join("\n")).not.toContain(text);
    expect(await arrived(a, agentId)).toEqual([]);
  }, 20_000);

  test("形の違う入力は validation、いない相手は conflict で断る", async () => {
    const { a, b, sa, aId, lines } = await connected(await memory(), { a: sending, b: sending });
    const params = { peerId: aId, agentId: leadOf(sa.shown), text, sendId };
    for (const wrong of [{ peerId: "x" }, { agentId: "" }, { text: " " }, { sendId: "" }]) {
      expect(await b.c.handlers.sendRemote({ ...params, ...wrong })).toMatchObject(invalid);
    }
    expect(await a.c.handlers.setRemoteSend({ id: "x", allow: true })).toMatchObject(invalid);
    const unknown = "0".repeat(64);
    expect(await b.c.handlers.sendRemote({ ...params, peerId: unknown })).toEqual(
      conflict("相手の PC とつながっていません"),
    );
    expect(await a.c.handlers.setRemoteSend({ id: unknown, allow: true })).toEqual(
      conflict("この相手の送信の許可は変更できません"),
    );
    expect(lines.join("\n")).not.toContain(text);
  }, 20_000);
});

describe.skipIf(cannotListen)("本物の Tls", () => {
  flows(real);
});
