// 別の PC から届いた 1 通を受ける Session.receive と hasMessage。
import { describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as settings from "../../domain/settings/settings";
import * as task from "../../domain/task/task";
import type * as timeline from "../../domain/timeline/timeline";
import { settle } from "../apptest/settle";
import { type Env, events, newEnv, permissionEvent, permissionItem, send, turnEnd, waitStatus } from "./helpers.test";
import type { Incoming } from "./session";

const text = "届いた文の目印";

// ok が偽になると、admit は refusal を投げる
function incoming(over: Partial<Incoming> = {}) {
  const gate = { ok: true, calls: 0 };
  const refusal = new Error("断る");
  const m: Incoming = {
    text,
    via: "書斎の PC",
    admit: () => {
      gate.calls++;
      if (!gate.ok) throw refusal;
    },
    ...over,
  };
  return { m, gate, refusal };
}

const receive = (e: Env, m: Incoming = incoming().m) => e.m.receive(e.id, m);

const messages = async (e: Env) => (await e.tl.list(e.id)).filter((ev) => ev.kind === "message");

const published = (e: Env) =>
  e.rec.events().filter((ev) => ev.type === "AgentEventAppended" && ev.event.kind === "message");

async function quietly<T>(fn: () => Promise<T>): Promise<{ got: T; logged: unknown[][] }> {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const got = await fn();
    return { got, logged: [...(log.mock.calls as unknown[][])] };
  } finally {
    log.mockRestore();
  }
}

describe("別の PC から届いた文を渡す", () => {
  test("停止中は起動して、溜まった文を流してから、前置きなしで渡し、送った PC の名前を残す", async () => {
    const e = newEnv("");
    await e.m.enqueue(e.id, { kind: "message", at: new Date(0), role: "user", from: "lead", text: "溜めた文" });

    expect(await receive(e, incoming({ text: "/clear" }).m)).toEqual({ kind: "accepted" });

    expect(e.cli.last().sent()).toEqual(["［lead より］溜めた文", "/clear"]);
    const got = (await messages(e)).at(-1) as timeline.MessageEvent;
    expect(got).toMatchObject({ role: "user", text: "/clear", via: "書斎の PC", messageID: "m1" });
    expect(got.from).toBeUndefined();
    expect(e.cli.last().sentMessageIDs().at(-1)).toBe("m1");
  });

  test.each([
    ["待機中", true],
    ["作業中", false],
  ])("%sは、動いているエージェントに渡す", async (_, idle) => {
    const e = newEnv("");
    await send(e, "最初");
    if (idle) {
      e.cli.last().emit(turnEnd());
      await waitStatus(e, "idle");
    }

    expect(await receive(e)).toEqual({ kind: "accepted" });
    expect(e.cli.starts()).toHaveLength(1);
    expect(e.cli.last().sent()).toEqual(["最初", text]);
    expect(e.m.status(e.id)).toBe("working");
  });

  test("対応待ちは渡し、許可の確認はそのまま残る", async () => {
    const e = newEnv("");
    await send(e, "最初");
    e.cli.last().emit(permissionEvent("r1"));
    await waitStatus(e, "waiting");

    expect(await receive(e)).toEqual({ kind: "accepted" });
    expect(e.cli.last().sent()).toEqual(["最初", text]);
    expect(e.m.status(e.id)).toBe("waiting");
    expect((await permissionItem(e, "r1")).permission).toBe("pending");
    expect(e.cli.last().responses()).toEqual([]);
  });

  test.each<[string, (e: Env) => Promise<void>]>([
    [
      "クローズ済み",
      async (e) => {
        const t = await e.store.findByAgent(e.id);
        await e.store.update(t.id, (cur) => task.closeAgent(cur, e.id));
      },
    ],
    [
      "アーカイブ済み",
      async (e) => {
        const t = await e.store.findByAgent(e.id);
        await e.store.update(t.id, (cur) => cur.archive());
      },
    ],
    [
      "AI がオフ",
      async (e) => {
        const def = settings.defaultAISettings;
        e.setAI(
          settings.newAISettings({
            ...def,
            claude: { ...def.claude, enabled: false },
            openai: { ...def.openai, enabled: true },
          }),
        );
      },
    ],
  ])("%sは断り、起動も記録もしない", async (_, arrange) => {
    const e = newEnv("");
    await arrange(e);
    await expect(receive(e)).rejects.toBeInstanceOf(ConflictError);
    expect(e.cli.starts()).toEqual([]);
    expect(await events(e)).toEqual([]);
  });

  test("削除して無くなったエージェントは NotFoundError", async () => {
    const e = newEnv("");
    await expect(e.m.receive(agent.newID(), incoming().m)).rejects.toBeInstanceOf(NotFoundError);
    expect(e.cli.starts()).toEqual([]);
  });

  test("起動できなければ投げ、記録しない", async () => {
    const e = newEnv("");
    e.cli.failStart(new Error("起動できません"));
    await expect(receive(e)).rejects.toThrow("起動できません");
    expect(await events(e)).toEqual([]);
  });
});

describe("記録する直前の確かめ", () => {
  test("起動の前に断れば、エージェントを起こさない", async () => {
    const e = newEnv("");
    const { m, gate, refusal } = incoming();
    gate.ok = false;
    await expect(receive(e, m)).rejects.toBe(refusal);
    expect(e.cli.starts()).toEqual([]);
    expect(await events(e)).toEqual([]);
  });

  test("起動を待つ間に外れたら、記録も送信もしない", async () => {
    const e = newEnv("");
    const release = e.cli.holdStart();
    const { m, gate, refusal } = incoming();
    const done = receive(e, m);
    done.catch(() => {});
    await settle();
    gate.ok = false;
    release();
    await expect(done).rejects.toBe(refusal);
    expect(await events(e)).toEqual([]);
    expect(e.cli.last().sent()).toEqual([]);
  });

  test("ほかの記録の保存を待つ間に外れたら、記録も送信もしない", async () => {
    const e = newEnv("");
    await send(e, "最初");
    // 起動の側が mu を取り終えたあと(溜め置きの読み取り)で止めてから、mu をふさぐ
    const releaseList = e.box.holdList();
    const { m, gate, refusal } = incoming();
    const done = receive(e, m);
    done.catch(() => {});
    await e.watch.until("溜め置きの読み取り", () => e.box.listsWaiting() === 1);
    const release = e.tl.holdAppend((ev) => ev.kind === "turn_end");
    e.cli.last().emit(turnEnd());
    await e.watch.until("turn_end の保存", () => e.tl.appendsWaiting() === 1);
    releaseList();
    await settle();
    gate.ok = false;
    release();
    await expect(done).rejects.toBe(refusal);
    expect(await messages(e)).toHaveLength(1);
    expect(e.cli.last().sent()).toEqual(["最初"]);
  });
});

describe("記録の前後で失敗したとき", () => {
  test("書き込みに失敗し、記録に無ければ、種類を変えて投げる", async () => {
    const e = newEnv("");
    const cause = new ConflictError("書けません");
    e.tl.failAppend(cause);
    const err = await receive(e).then(
      () => undefined,
      (x: unknown) => x as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ConflictError);
    expect(err?.message).not.toContain(text);
    expect(err?.cause).toBe(cause);
    expect(await events(e)).toEqual([]);
    expect(e.cli.last().sent()).toEqual([]);
  });

  test("書き込みがエラーを返しても行が残れば recorded で、発行だけして渡さない", async () => {
    const e = newEnv("");
    e.tl.failAfterWrite(new Error("fsync"));
    const { got } = await quietly(() => receive(e));
    expect(got).toEqual({ kind: "recorded" });
    expect(await messages(e)).toHaveLength(1);
    expect(published(e)).toHaveLength(1);
    expect(e.cli.last().sent()).toEqual([]);
    expect(await e.box.list(e.id)).toEqual([]);
    expect(e.m.status(e.id)).not.toBe("working");
  });

  test("渡すところで失敗したら recorded で、溜め置きに積まず、ログは種類だけ", async () => {
    const e = newEnv("");
    e.cli.failNextSend(0, new TypeError(`送れません ${text}`));
    const { got, logged } = await quietly(() => receive(e));
    expect(got).toEqual({ kind: "recorded" });
    expect(await messages(e)).toHaveLength(1);
    expect(published(e)).toHaveLength(1);
    expect(await e.box.list(e.id)).toEqual([]);
    expect(logged).toEqual([[expect.any(String), { agent: e.id.toString(), err: "TypeError" }]]);
  });

  test("読み直しも失敗したら unconfirmed で、発言の ID を返し、渡さない", async () => {
    const e = newEnv("");
    await send(e, "最初");
    e.tl.failAppend(new Error("書けません"));
    e.tl.failList(new Error("読めません"));
    expect(await receive(e)).toEqual({ kind: "unconfirmed", messageID: "m2" });
    expect(e.cli.last().sent()).toEqual(["最初"]);
  });

  test("hasMessage は記録にあるかを返し、読めなければ投げる", async () => {
    const e = newEnv("");
    await receive(e);
    expect(await e.m.hasMessage(e.id, "m1")).toBe(true);
    expect(await e.m.hasMessage(e.id, "m9")).toBe(false);
    e.tl.failList(new Error("読めません"));
    await expect(e.m.hasMessage(e.id, "m1")).rejects.toThrow("読めません");
  });
});
