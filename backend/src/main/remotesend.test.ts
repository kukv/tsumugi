import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import * as remote from "../domain/remote/remote";
import { gitT, hasGit, isolate, setup, timeout } from "../infra/git/helpers.test";
import {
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
} from "./remotehelpers.test";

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

// git の環境変数を戻す
setup();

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

describe.skipIf(!hasGit)("受信の途中でクローズして削除する", () => {
  // 宛先のエージェントに本物の worktree を作り、送信を許してつなぐ
  async function deletable() {
    isolate();
    const k = await connected(await memory(), { a: sending, b: sending }, async (sa) => {
      const m = sa.shown.agents[0];
      if (m === undefined) throw new Error("エージェントがいない");
      const repoDir = m.repoDir.toString();
      mkdirSync(repoDir, { recursive: true });
      await gitT(repoDir, "init", "-b", "main");
      await gitT(repoDir, "commit", "--allow-empty", "-m", "init");
      await gitT(repoDir, "update-ref", "refs/remotes/origin/main", "HEAD");
      mkdirSync(path.dirname(m.worktree.toString()), { recursive: true });
      await gitT(repoDir, "worktree", "add", "-b", "feature/sso", m.worktree.toString());
    });
    const member = k.sa.shown.agents[0];
    if (member === undefined) throw new Error("エージェントがいない");
    const agentId = member.id.toString();
    await k.a.c.handlers.setRemoteSend({ id: k.bId, allow: true });
    const send = (id: string) => k.b.c.handlers.sendRemote({ peerId: k.aId, agentId, text, sendId: id });
    // 記録、溜め置きなど、名前に ID を持つものと worktree
    const left = () => {
      const { files, directories } = snapshot(k.sa.dir);
      const named = [...files.keys(), ...directories].filter((f) => f.includes(agentId));
      return existsSync(member.worktree.toString()) ? [...named, "worktree"] : named;
    };
    // クローズと削除を頼む。クローズがエージェントの停止を待ち始めてから返る
    const remove = async () => {
      const retiring = Promise.withResolvers<void>();
      const retire = k.a.c.sessions.retire.bind(k.a.c.sessions);
      k.a.c.sessions.retire = (id) => {
        const done = retire(id);
        retiring.resolve();
        return done;
      };
      const done = (async () => {
        expect(await k.a.c.handlers.closeAgent({ agentId })).toMatchObject({ ok: true });
        expect(await k.a.c.handlers.deleteAgents({ agentIds: [agentId], discard: true })).toEqual({
          ok: true,
          value: [],
        });
      })();
      await retiring.promise;
      return { done };
    };
    return { ...k, send, left, remove };
  }

  // 返事の打ち切りの時計を捕まえ、返した関数で鳴らす(実際の 20 秒は待たない)
  function holdDeadline() {
    const real = globalThis.setTimeout;
    const held: (() => void)[] = [];
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if (ms !== undefined && ms > 19_000 && ms <= 20_000) held.push(fn);
      return real(fn, ms);
    }) as typeof setTimeout);
    return () => {
      spy.mockRestore();
      expect(held).toHaveLength(1);
      held[0]?.();
    };
  }

  const noTask = conflict("相手の PC にこのタスクかエージェントはありません");

  test(
    "起動の途中: 削除のあとに記録もフォルダも作り直されず、送り直しは断る",
    async () => {
      const e = await deletable();
      const release = e.a.cli.holdStart();
      const start = e.a.cli.start.bind(e.a.cli);
      const starting = Promise.withResolvers<void>();
      e.a.cli.start = (opts) => {
        starting.resolve();
        return start(opts);
      };
      const expire = holdDeadline();
      const first = e.send("s1");
      await starting.promise;
      expire();
      expect(await first).toEqual(conflict("相手の PC が混み合っています。少し待って、もう一度送信してください"));

      const { done } = await e.remove();
      release();
      await done;
      expect(e.a.cli.processes()[0]?.sent()).toEqual([]);
      expect(e.left()).toEqual([]);

      expect(await e.send("s1")).toEqual(noTask);
      expect(await e.send("s2")).toEqual(noTask);
      expect(e.left()).toEqual([]);
    },
    timeout,
  );

  test(
    "記録のあと渡す途中: 削除のあとに記録もフォルダも作り直されず、次の送信は断る",
    async () => {
      const e = await deletable();
      expect(await e.send("s0")).toEqual({ ok: true, value: "sent" });
      const p = e.a.cli.processes()[0];
      if (p === undefined) throw new Error("プロセスが無い");
      const sendUser = p.sendUser.bind(p);
      const entered = Promise.withResolvers<void>();
      const held = Promise.withResolvers<void>();
      p.sendUser = async (...args) => {
        entered.resolve();
        await held.promise;
        return sendUser(...args);
      };
      const expire = holdDeadline();
      const first = e.send("s1");
      await entered.promise;
      expire();
      expect(await first).toEqual({ ok: true, value: "unknown" });
      expect(e.left()).not.toEqual([]);

      const { done } = await e.remove();
      held.resolve();
      await done;
      expect(e.left()).toEqual([]);

      expect(await e.send("s2")).toEqual(noTask);
      expect(e.left()).toEqual([]);
    },
    timeout,
  );
});
