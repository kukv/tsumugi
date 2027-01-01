// 別の PC から届いた 1 通を受ける Session.receive と hasMessage。
import { describe, expect, spyOn, test } from "bun:test";
import * as agent from "../../domain/agent/agent";
import { ConflictError, NotFoundError } from "../../domain/errors";
import * as settings from "../../domain/settings/settings";
import * as task from "../../domain/task/task";
import type * as timeline from "../../domain/timeline/timeline";
import { settle } from "../apptest/settle";
import {
  deliver,
  type Env,
  events,
  fromEvent,
  newEnv,
  permissionEvent,
  permissionItem,
  send,
  turnEnd,
  waitStatus,
} from "./helpers.test";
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
        await e.store.update(t.id, (cur) => task.closeAgent(cur, e.id, new Date(0)));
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

// 起動の前の確かめは通し、記録の直前で断る。onRefuse は断る直前に呼ぶ(そのときの起こしたプロセスに手を入れるため)
function refusingBeforeRecord(onRefuse: () => void = () => {}) {
  const refusal = new Error("断る");
  let calls = 0;
  const { m } = incoming({
    admit: () => {
      if (++calls < 2) return;
      onRefuse();
      throw refusal;
    },
  });
  return { m, refusal };
}

// 起動を待たせて receive を始め、meanwhile を呼んでから起動させる
async function receiveHeld(e: Env, m: Incoming, meanwhile: () => Promise<void> = async () => {}) {
  const release = e.cli.holdStart();
  const done = receive(e, m);
  done.catch(() => {});
  await settle();
  const other = meanwhile();
  other.catch(() => {});
  await settle();
  release();
  return { done, other };
}

// fn の操作が終わるまで、あとの操作を待たせる
function holdOp(e: Env) {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { held: e.m.exclusively(e.id, () => promise), release: () => resolve() };
}

describe("断ったときに、起こしたエージェントを止める", () => {
  test("停止中に届いて起動のあとで断ると停止中に戻り、次の送信で起動して届く", async () => {
    const e = newEnv("");
    const { m, refusal } = refusingBeforeRecord();
    const { done } = await receiveHeld(e, m);

    await expect(done).rejects.toBe(refusal);
    expect(e.cli.last().stops()).toBe(1);
    expect(e.m.status(e.id)).toBe("stopped");
    expect(await events(e)).toEqual([]);
    expect(await e.box.list(e.id)).toEqual([]);

    expect(await receive(e)).toEqual({ kind: "accepted" });
    expect(e.cli.starts()).toHaveLength(2);
    expect(e.cli.last().sent()).toEqual([text]);
  });

  test.each<[string, (e: Env) => Promise<void>, string]>([
    ["手元の送信", (e) => send(e, "手元の文"), "手元の文"],
    ["リードからの文", (e) => deliver(e, fromEvent("lead", "頼む")), "［lead より］頼む"],
  ])("起動中に%sが重なったら止めず、その文が届く", async (_, other, want) => {
    const e = newEnv("");
    const { m, refusal } = refusingBeforeRecord();
    const held = await receiveHeld(e, m, () => other(e));

    await expect(held.done).rejects.toBe(refusal);
    await held.other;
    await settle();
    expect(e.cli.starts()).toHaveLength(1);
    expect(e.cli.last().stops()).toBe(0);
    expect(e.cli.last().sent()).toEqual([want]);
    expect(e.m.status(e.id)).toBe("working");
  });

  test("止めている途中に来た送信は、止め終わってから起動し直して届く", async () => {
    const e = newEnv("");
    let release = () => {};
    const { m, refusal } = refusingBeforeRecord(() => {
      release = e.cli.last().holdStop();
    });
    const done = receive(e, m);
    done.catch(() => {});
    await e.watch.until("停止の途中", () => e.cli.processes()[0]?.stops() === 1);
    const sent = send(e, "手元の文");
    await settle();
    expect(e.cli.starts()).toHaveLength(1);
    release();

    await expect(done).rejects.toBe(refusal);
    await sent;
    expect(e.cli.starts()).toHaveLength(2);
    expect(e.cli.processes()[0]?.sent()).toEqual([]);
    expect(e.cli.last().sent()).toEqual(["手元の文"]);
    expect(e.m.status(e.id)).toBe("working");
  });

  test("溜まった文を流したあとなら止めない", async () => {
    const e = newEnv("");
    await e.m.enqueue(e.id, fromEvent("lead", "溜めた文"));
    const { m, refusal } = refusingBeforeRecord();

    await expect(receive(e, m)).rejects.toBe(refusal);
    expect(e.cli.last().stops()).toBe(0);
    expect(e.cli.last().sent()).toEqual(["［lead より］溜めた文"]);
    expect(e.m.status(e.id)).toBe("working");
  });

  test.each([
    ["待機中", true, "idle"],
    ["作業中", false, "working"],
  ] as const)("もともと動いていた%sのエージェントは止めない", async (_, idle, want) => {
    const e = newEnv("");
    await send(e, "最初");
    if (idle) {
      e.cli.last().emit(turnEnd());
      await waitStatus(e, "idle");
    }
    const { m, refusal } = refusingBeforeRecord();

    await expect(receive(e, m)).rejects.toBe(refusal);
    expect(e.cli.last().stops()).toBe(0);
    expect(e.m.status(e.id)).toBe(want);
  });

  test("リードの ws_close が重なったら、あとで止めて、次の ws_close が通る", async () => {
    const e = newEnv("");
    const { m, refusal } = refusingBeforeRecord();
    let closed: boolean | undefined;
    const held = await receiveHeld(e, m, async () => {
      closed = await e.m.retireIdle(e.id);
    });

    await expect(held.done).rejects.toBe(refusal);
    await held.other;
    expect(closed).toBe(false);
    await settle();
    expect(e.cli.last().stops()).toBe(1);
    expect(e.m.status(e.id)).toBe("stopped");
    expect(await e.m.retireIdle(e.id)).toBe(true);
  });

  test.each<[string, (e: Env) => Promise<unknown>]>([
    [
      "別の相手の断り",
      async (e) => {
        const other = refusingBeforeRecord();
        // 外側の expect の rejects と待ちが重なると、bun 1.4.4 では止まる
        expect(await receive(e, other.m).catch((err: unknown) => err)).toBe(other.refusal);
      },
    ],
    ["中断", (e) => e.m.interrupt(e.id)],
  ])("%sが重なったら、あとで止めて停止中に戻す", async (_, other) => {
    const e = newEnv("");
    const { m, refusal } = refusingBeforeRecord();
    const held = await receiveHeld(e, m, async () => {
      await other(e);
    });

    await expect(held.done).rejects.toBe(refusal);
    await held.other;
    await settle();
    expect(e.cli.starts()).toHaveLength(1);
    expect(e.cli.last().stops()).toBe(1);
    expect(e.m.status(e.id)).toBe("stopped");
  });

  test("あとの確かめでも待ちがあれば残し、確かめ直しを繰り返さない", async () => {
    const e = newEnv("");
    const { m, refusal } = refusingBeforeRecord();
    let op: ReturnType<typeof holdOp> | undefined;
    const held = await receiveHeld(e, m, () => {
      op = holdOp(e);
      return op.held;
    });
    // 待ちの操作が終わらなくても、receive は返る
    await expect(held.done).rejects.toBe(refusal);
    const later = e.m.interrupt(e.id);
    op?.release();
    await later;
    await settle();
    expect(e.cli.last().stops()).toBe(0);
    expect(e.m.status(e.id)).toBe("starting");
  });

  test("待ちの間に別のプロセスに起動し直していたら、止めない", async () => {
    const e = newEnv("");
    const { m, refusal } = refusingBeforeRecord();
    const held = await receiveHeld(e, m, async () => {
      await Promise.all([e.m.stop(e.id), send(e, "手元の文")]);
    });

    await expect(held.done).rejects.toBe(refusal);
    await held.other;
    await settle();
    expect(e.cli.starts()).toHaveLength(2);
    expect(e.cli.last().stops()).toBe(0);
    expect(e.m.status(e.id)).toBe("working");
  });

  test("あとの確かめで止めるのに失敗しても、ログは種類だけ", async () => {
    const e = newEnv("");
    let restore = () => {};
    const { m, refusal } = refusingBeforeRecord(() => {
      const p = e.cli.last();
      const stop = p.stop.bind(p);
      p.stop = async () => {
        throw new TypeError(`止められません ${text}`);
      };
      restore = () => {
        p.stop = stop;
      };
    });

    const { logged } = await quietly(async () => {
      const held = await receiveHeld(e, m, () => e.m.interrupt(e.id));
      await expect(held.done).rejects.toBe(refusal);
      await settle();
    });
    restore();
    expect(logged).toEqual([[expect.any(String), { agent: e.id.toString(), err: "TypeError" }]]);
  });

  test("起動済みで、まだ何も渡していないエージェントは止めない", async () => {
    const e = newEnv("");
    e.tl.failAppend(new Error("書けません"));
    await expect(receive(e)).rejects.toThrow("会話の記録を保存できません");
    e.tl.failAppend(undefined);
    const { m, refusal } = refusingBeforeRecord();

    await expect(receive(e, m)).rejects.toBe(refusal);
    expect(e.cli.starts()).toHaveLength(1);
    expect(e.cli.last().stops()).toBe(0);
  });

  test("起こしたプロセスが確認を待っていたら、記録を増やさないよう止めない", async () => {
    const e = newEnv("");
    const release = e.tl.holdAppend((ev) => ev.kind === "permission_request");
    let refused = false;
    const { m, refusal } = refusingBeforeRecord(() => {
      refused = true;
    });
    const listed = e.box.holdList();
    const done = receive(e, m);
    done.catch(() => {});
    await e.watch.until("溜め置きの読み取り", () => e.box.listsWaiting() === 1);
    e.cli.last().emit(permissionEvent("r1"));
    await e.watch.until("確認の保存", () => e.tl.appendsWaiting() === 1);
    release();
    await waitStatus(e, "waiting");
    listed();

    await expect(done).rejects.toBe(refusal);
    expect(refused).toBe(true);
    expect(e.cli.last().stops()).toBe(0);
    expect((await events(e)).map((ev) => ev.kind)).toEqual(["permission_request"]);
  });

  test("止めるのに失敗しても元の断りを投げ、ログは種類だけ", async () => {
    const e = newEnv("");
    let restore = () => {};
    const { m, refusal } = refusingBeforeRecord(() => {
      const p = e.cli.last();
      const stop = p.stop.bind(p);
      p.stop = async () => {
        throw new TypeError(`止められません ${text}`);
      };
      restore = () => {
        p.stop = stop;
      };
    });

    const { got, logged } = await quietly(() =>
      receive(e, m).then(
        () => undefined,
        (err: unknown) => err,
      ),
    );
    restore();
    expect(got).toBe(refusal);
    expect(logged).toEqual([[expect.any(String), { agent: e.id.toString(), err: "TypeError" }]]);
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
