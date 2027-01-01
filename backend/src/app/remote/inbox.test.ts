import { describe, expect, test } from "bun:test";
import * as remote from "../../domain/remote/remote";
import { settle } from "../apptest/settle";
import type { Received } from "../session/session";
import { Inbox, Refused } from "./inbox";

const one = remote.newFingerprint("1".padStart(64, "0"));
const two = remote.newFingerprint("2".padStart(64, "0"));

function setup() {
  const state = { now: 0, allowed: true, runs: 0, result: { kind: "accepted" } as Received | Error };
  const found = { value: false as boolean | Error, asked: [] as string[] };
  const inbox = new Inbox(
    () => new Date(state.now),
    () => {
      if (!state.allowed) throw new Refused("denied");
    },
  );
  const run = async (): Promise<Received> => {
    state.runs++;
    if (state.result instanceof Error) throw state.result;
    return state.result;
  };
  const hasMessage = async (messageID: string) => {
    found.asked.push(messageID);
    if (found.value instanceof Error) throw found.value;
    return found.value;
  };
  const accept = (sendId: string, peer = one, r = run, admitted = () => false, has = hasMessage) =>
    inbox.accept(peer, sendId, r, has, admitted);
  return { state, found, accept };
}

async function refusedAs(p: Promise<unknown>, reason: remote.RefusedReason) {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(Refused);
  expect((e as Refused).reason).toBe(reason);
}

describe("覚えた ID", () => {
  test("受け付けた ID は、許可が無くなっても同じ結果を返し、もう渡さない", async () => {
    const e = setup();
    expect(await e.accept("s1")).toBe("accepted");
    e.state.allowed = false;
    expect(await e.accept("s1")).toBe("accepted");
    expect(e.state.runs).toBe(1);
  });

  test("分からないで終わった ID も覚える", async () => {
    const e = setup();
    e.state.result = { kind: "recorded" };
    expect(await e.accept("s1")).toBe("uncertain");
    e.state.result = { kind: "accepted" };
    expect(await e.accept("s1")).toBe("uncertain");
    expect(e.state.runs).toBe(1);
  });

  test("断った ID は覚えない", async () => {
    const e = setup();
    e.state.result = new Error("失敗");
    await expect(e.accept("s1")).rejects.toThrow("失敗");
    e.state.result = { kind: "accepted" };
    expect(await e.accept("s1")).toBe("accepted");
    expect(e.state.runs).toBe(2);
  });

  test("別の相手の同じ ID は別に数える", async () => {
    const e = setup();
    await e.accept("s1", one);
    expect(await e.accept("s1", two)).toBe("accepted");
    expect(e.state.runs).toBe(2);
  });

  test("新しいほうから 32 個を覚える", async () => {
    const e = setup();
    for (let i = 0; i < 33; i++) {
      e.state.now += 10_000;
      await e.accept(`s${i}`);
    }
    e.state.now += 60_000;
    await e.accept("s1");
    expect(e.state.runs).toBe(33);
    await e.accept("s0");
    expect(e.state.runs).toBe(34);
  });
});

describe("未確認の ID", () => {
  async function unconfirmed() {
    const e = setup();
    e.state.result = { kind: "unconfirmed", messageID: "m1" };
    expect(await e.accept("s1")).toBe("uncertain");
    e.state.result = { kind: "accepted" };
    return e;
  }

  test("まだ読めなければ uncertain のままで、渡さない", async () => {
    const e = await unconfirmed();
    e.found.value = new Error("読めません");
    expect(await e.accept("s1")).toBe("uncertain");
    expect(await e.accept("s1")).toBe("uncertain");
    expect(e.found.asked).toEqual(["m1", "m1"]);
    expect(e.state.runs).toBe(1);
  });

  test("記録にあれば uncertain で、そのあとは読み直さない", async () => {
    const e = await unconfirmed();
    e.found.value = true;
    expect(await e.accept("s1")).toBe("uncertain");
    e.found.value = false;
    expect(await e.accept("s1")).toBe("uncertain");
    expect(e.found.asked).toEqual(["m1"]);
    expect(e.state.runs).toBe(1);
  });

  test("記録に無ければ受け付ける", async () => {
    const e = await unconfirmed();
    expect(await e.accept("s1")).toBe("accepted");
    expect(e.state.runs).toBe(2);
  });

  test("記録に無く、許可が無ければ denied", async () => {
    const e = await unconfirmed();
    e.state.allowed = false;
    await refusedAs(e.accept("s1"), "denied");
    expect(e.state.runs).toBe(1);
  });
});

describe("許可と上限", () => {
  test("許可が無ければ denied で、渡さず、1 分の数にも入れない", async () => {
    const e = setup();
    e.state.allowed = false;
    for (let i = 0; i < 20; i++) await refusedAs(e.accept(`s${i}`), "denied");
    expect(e.state.runs).toBe(0);
    e.state.allowed = true;
    for (let i = 0; i < 10; i++) expect(await e.accept(`t${i}`)).toBe("accepted");
  });

  test("処理中は、同じ ID も別の ID も busy。別の相手は待たせない", async () => {
    const e = setup();
    const held = Promise.withResolvers<Received>();
    const first = e.accept("s1", one, () => held.promise);
    expect(await e.accept("s1")).toBe("busy");
    expect(await e.accept("s2")).toBe("busy");
    expect(await e.accept("s1", two)).toBe("accepted");
    held.resolve({ kind: "accepted" });
    expect(await first).toBe("accepted");
    expect(await e.accept("s2")).toBe("accepted");
  });

  test("処理中に許可が外れても、同じ ID は busy(届いていないと答えない)。別の ID は denied", async () => {
    const e = setup();
    const held = Promise.withResolvers<Received>();
    const first = e.accept("s1", one, () => held.promise);
    e.state.allowed = false;
    expect(await e.accept("s1")).toBe("busy");
    await refusedAs(e.accept("s2"), "denied");
    held.resolve({ kind: "accepted" });
    expect(await first).toBe("accepted");
  });

  test("記録に無いと分かった ID を受け付け直している間、同じ ID は busy", async () => {
    const e = setup();
    e.state.result = { kind: "unconfirmed", messageID: "m1" };
    await e.accept("s1");
    const held = Promise.withResolvers<Received>();
    const again = e.accept("s1", one, () => held.promise);
    await settle();
    e.state.allowed = false;
    expect(await e.accept("s1")).toBe("busy");
    held.resolve({ kind: "accepted" });
    expect(await again).toBe("accepted");
  });

  test("1 分に 11 通目は busy で、1 分たてば通る。覚えた ID は数えない", async () => {
    const e = setup();
    for (let i = 0; i < 10; i++) {
      expect(await e.accept(`s${i}`)).toBe("accepted");
      expect(await e.accept(`s${i}`)).toBe("accepted");
      e.state.now += 1_000;
    }
    expect(await e.accept("s10")).toBe("busy");
    expect(await e.accept("s10", two)).toBe("accepted");
    // 1 通目から 59.999 秒
    e.state.now = 59_999;
    expect(await e.accept("s10")).toBe("busy");
    e.state.now = 60_000;
    expect(await e.accept("s10")).toBe("accepted");
    expect(await e.accept("s11")).toBe("busy");
  });

  test("失敗した分も、処理を始めたので数える", async () => {
    const e = setup();
    e.state.result = new Error("失敗");
    for (let i = 0; i < 10; i++) await expect(e.accept(`s${i}`)).rejects.toThrow("失敗");
    expect(await e.accept("s10")).toBe("busy");
  });
});

describe("処理中の ID の送り直し", () => {
  test("記録に進んでいれば uncertain", async () => {
    const e = setup();
    const held = Promise.withResolvers<Received>();
    let admitted = false;
    const first = e.accept(
      "s1",
      one,
      () => held.promise,
      () => admitted,
    );
    expect(await e.accept("s1")).toBe("busy");
    admitted = true;
    e.state.allowed = false;
    expect(await e.accept("s1")).toBe("uncertain");
    held.resolve({ kind: "accepted" });
    expect(await first).toBe("accepted");
    expect(await e.accept("s1")).toBe("accepted");
  });

  test("未確認の ID を読み直している間は uncertain", async () => {
    const e = setup();
    e.state.result = { kind: "unconfirmed", messageID: "m1" };
    await e.accept("s1");
    const held = Promise.withResolvers<boolean>();
    const again = e.accept("s1", one, undefined, undefined, () => held.promise);
    expect(await e.accept("s1")).toBe("uncertain");
    held.resolve(true);
    expect(await again).toBe("uncertain");
  });
});

describe("覚えている ID の送り直しは busy にしない", () => {
  // s1 を result で覚えてから、1 分の上限まで使うか、別の送信を処理中にする
  async function remembered(result: Received, blocked: "ほかの送信の処理中" | "1 分の上限") {
    const e = setup();
    e.state.result = result;
    await e.accept("s1");
    e.state.result = { kind: "accepted" };
    const held = Promise.withResolvers<Received>();
    if (blocked === "ほかの送信の処理中") void e.accept("other", one, () => held.promise);
    else for (let i = 0; i < 9; i++) await e.accept(`t${i}`);
    // どちらでも、新しい ID は busy
    expect(await e.accept("new")).toBe("busy");
    return { ...e, release: () => held.resolve({ kind: "accepted" }) };
  }

  test.each([
    ["accepted", "ほかの送信の処理中", "accepted"],
    ["accepted", "1 分の上限", "accepted"],
    ["recorded", "ほかの送信の処理中", "uncertain"],
    ["recorded", "1 分の上限", "uncertain"],
  ] as const)("%s で覚えた ID は、%sでも同じ答え", async (kind, blocked, want) => {
    const e = await remembered({ kind }, blocked);
    expect(await e.accept("s1")).toBe(want);
    e.release();
  });

  test("未確認の ID は、ほかの送信の処理中は読み直さず uncertain で、空いてから読み直す", async () => {
    const e = await remembered({ kind: "unconfirmed", messageID: "m1" }, "ほかの送信の処理中");
    e.state.allowed = false;
    expect(await e.accept("s1")).toBe("uncertain");
    expect(e.found.asked).toEqual([]);
    e.state.allowed = true;
    e.release();
    await settle();
    const runs = e.state.runs;
    expect(await e.accept("s1")).toBe("accepted");
    expect(e.found.asked).toEqual(["m1"]);
    expect(e.state.runs).toBe(runs + 1);
  });

  test.each([
    ["記録にあれば uncertain", true, "uncertain"],
    ["記録に無ければ busy", false, "busy"],
  ] as const)("1 分の上限で未確認の ID を読み直し、%s", async (_, found, want) => {
    const e = await remembered({ kind: "unconfirmed", messageID: "m1" }, "1 分の上限");
    e.found.value = found;
    expect(await e.accept("s1")).toBe(want);
    expect(e.found.asked).toEqual(["m1"]);
  });
});
