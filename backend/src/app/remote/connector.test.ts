import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { ConflictError, ValidationError } from "../../domain/errors";
import { settle } from "../apptest/settle";
import { UnavailableError, UnknownOutcomeError } from "./errors";
import { channels, outcome, World } from "./helpers.test";
import { Receipts } from "./receipts";
import { serveTrusted } from "./serve";
import { maxMessageBytes, plainCodec } from "./wire";

let w: World;
const spies = (["info", "warn", "error"] as const).map((m) => spyOn(console, m));
beforeEach(() => {
  w = new World();
  for (const s of spies) s.mockImplementation(() => {});
});
afterEach(() => w.host.setAccepting(false));

const minute = 60_000;

describe("途中で切れた要求", () => {
  for (const method of ["send", "createTask"]) {
    test(`${method}: 届く前に切れたら、つなぎ直して 1 回だけ実行する`, async () => {
      const c = await w.online();
      w.tap.up = () => [];
      const got = c.call(method, { n: 1 });
      await settle();
      expect(w.endpoint.calls).toEqual([]);
      w.tap = {};
      w.cut();
      await w.clock.advance(1000);
      expect(await got).toEqual({ ok: true, value: method });
      expect(w.endpoint.calls).toEqual([{ method, params: { n: 1 } }]);
    });

    test(`${method}: 実行中に切れたら、終わりを待って前の結果を返す`, async () => {
      const c = await w.online();
      let finish: (result: unknown) => void = () => {};
      w.endpoint.answer = () => new Promise((r) => (finish = r));
      const got = c.call(method, {});
      await settle();
      w.cut();
      await w.clock.advance(1000);
      expect(w.states.at(-1)).toBe("online 1");
      expect(await outcome(got)).toBe("pending");
      finish({ ok: true, value: "できた" });
      expect(await got).toEqual({ ok: true, value: "できた" });
      expect(w.endpoint.calls).toHaveLength(1);
    });

    test(`${method}: 返事の前に切れたら、覚えた結果を返す`, async () => {
      const c = await w.online();
      w.tap.down = () => [];
      const got = c.call(method, {});
      await settle();
      expect(w.endpoint.calls).toHaveLength(1);
      w.tap = {};
      w.cut();
      await w.clock.advance(1000);
      expect(await got).toEqual({ ok: true, value: method });
      expect(w.endpoint.calls).toHaveLength(1);
    });
  }

  test("相手が起動し直していたら、状態を変える要求は送り直さず、読むだけの要求は送り直す", async () => {
    const c = await w.online();
    w.tap.up = () => [];
    const sent = c.call("send", {});
    const read = c.call("tree", undefined);
    await settle();
    w.tap = {};
    w.host.setAccepting(false);
    w.host = w.newHost({ version: "1", boot: "boot-2" });
    void sent.catch(() => {});
    await w.clock.advance(1000);
    const e = await outcome(sent);
    expect(e).toBeInstanceOf(UnknownOutcomeError);
    expect((e as Error).message).toBe("届いたか分かりません。画面を見て確かめてください");
    expect(await read).toEqual({ ok: true, value: "tree" });
    expect(w.endpoint.calls.map((x) => x.method)).toEqual(["tree"]);
  });

  test("切れたまま送ってから 10 分たったら、待つのをやめて unknown_outcome にし、あとでつながっても送り直さない", async () => {
    const c = await w.online();
    w.tap.up = () => [];
    const sent = c.call("send", {});
    await w.clock.advance(minute / 6);
    w.reachable = false;
    w.cut();
    await w.clock.advance(10 * minute - minute / 6 - 1);
    expect(await outcome(sent)).toBe("pending");
    await w.clock.advance(1);
    expect(await outcome(sent)).toBeInstanceOf(UnknownOutcomeError);
    w.tap = {};
    w.reachable = true;
    await w.clock.advance(minute);
    expect(w.states.at(-1)).toBe("online 1");
    expect(w.endpoint.calls).toEqual([]);
  });

  test("つながっているあいだは、10 分より長くかかる操作も待つ", async () => {
    const c = await w.online();
    let finish: (result: unknown) => void = () => {};
    w.endpoint.answer = () => new Promise((r) => (finish = r));
    const got = c.call("createTask", {});
    await w.clock.advance(20 * minute);
    expect(await outcome(got)).toBe("pending");
    finish({ ok: true });
    expect(await got).toEqual({ ok: true });
  });

  test("つなぎ直して送り直せたら、送ってから 10 分を過ぎても待つ", async () => {
    const c = await w.online();
    let finish: (result: unknown) => void = () => {};
    w.endpoint.answer = () => new Promise((r) => (finish = r));
    const got = c.call("createTask", {});
    await settle();
    w.cut();
    await w.clock.advance(20 * minute);
    expect(await outcome(got)).toBe("pending");
    finish({ ok: true });
    expect(await got).toEqual({ ok: true });
    expect(w.endpoint.calls).toHaveLength(1);
  });

  test("待っているあいだに断られたら、状態を変える要求は unknown_outcome、読むだけの要求は unavailable にする", async () => {
    const c = await w.online();
    w.tap.up = () => [];
    const sent = c.call("send", {});
    const read = c.call("tree", undefined);
    await settle();
    w.tap = {};
    w.peers.items = [];
    w.cut();
    void Promise.allSettled([sent, read]);
    await w.clock.advance(1000);
    expect(await outcome(sent)).toBeInstanceOf(UnknownOutcomeError);
    expect(await outcome(read)).toBeInstanceOf(UnavailableError);
  });

  test("相手を外したら、待っている要求を終わらせ、つなぎ直さない", async () => {
    const c = await w.online();
    w.tap.up = () => [];
    const sent = c.call("send", {});
    await settle();
    c.close();
    expect(await outcome(sent)).toBeInstanceOf(UnknownOutcomeError);
    await w.clock.advance(minute);
    expect(w.dials).toBe(1);
    expect(w.states).toEqual(["connecting", "online 1"]);
  });
});

describe("Receipts", () => {
  test("結果は終わってから 10 分覚え、そのあとの再送も実行しない。相手が違えば別の要求とみなす", async () => {
    const r = new Receipts(w.clock);
    let runs = 0;
    const run = async () => ({ result: ++runs });
    await r.run("a", "1", run);
    await w.clock.advance(10 * minute - 1);
    expect(await r.run("a", "1", run)).toEqual({ result: 1 });
    await w.clock.advance(1);
    expect(await r.run("a", "1", run)).toEqual({ lost: "expired" });
    expect(await r.run("b", "1", run)).toEqual({ result: 2 });
  });
});

describe("要求", () => {
  test("つながっていなければ、送らずに unavailable", async () => {
    w.reachable = false;
    const c = await w.online();
    expect(await outcome(c.call("send", {}))).toBeInstanceOf(UnavailableError);
    w.reachable = true;
    await w.clock.advance(1000);
    expect(w.endpoint.calls).toEqual([]);
  });

  test("相手の Result は、失敗もそのまま返す", async () => {
    const c = await w.online();
    const result = { ok: false, error: { code: "need_base", message: "m", candidates: ["a"] } };
    w.endpoint.answer = () => Promise.resolve(result);
    expect(await c.call("createTask", {})).toEqual(result);
  });

  test("許していない操作は、つなぐ側が送らず、送られても受ける側が流さない", async () => {
    const c = await w.online();
    const e = await outcome(c.call("setSandbox", {}));
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toBe("いまの状態ではできません: この操作は、相手の PC の画面で行ってください");
    c.close();
    const careless = w.connector({ restricted: false });
    careless.start();
    await settle();
    for (const method of ["setSandbox", "setRemoteAccess", "revokePeer", "constructor", "未来の操作"]) {
      expect(await outcome(careless.call(method, {}))).toBeInstanceOf(ConflictError);
    }
    expect(w.endpoint.calls).toEqual([]);
  });

  test("setViewing は接続ごとの状態なので、返事の前に切れたら、もう一度流す", async () => {
    const c = await w.online();
    w.tap.down = () => [];
    const got = c.call("setViewing", { agentId: "a" });
    await settle();
    w.tap = {};
    w.cut();
    await w.clock.advance(1000);
    await got;
    expect(w.endpoint.calls).toHaveLength(2);
  });

  test("相手からのメッセージは、並べたものだけを受ける", async () => {
    await w.online();
    w.endpoint.push("agentEvent", { agentId: "a", kind: "text" });
    w.endpoint.push("windowFrame", { fullscreen: true });
    w.endpoint.push("attentionOpen", {});
    w.endpoint.push("badge", { count: 1 });
    await settle();
    expect(w.pushes).toEqual([
      { name: "agentEvent", payload: { agentId: "a", kind: "text" } },
      { name: "badge", payload: { count: 1 } },
    ]);
  });
});

describe("大きさ", () => {
  test("20 MB の添付を、1 MiB より小さい 1 通に分けて運ぶ", async () => {
    let longest = 0;
    w.tap = { up: (t) => ((longest = Math.max(longest, t.length)), [t]) };
    const c = await w.online();
    const data = "あ".repeat(100) + "A".repeat(28 * 1024 * 1024);
    await c.call("addAttachment", { data });
    const got = w.endpoint.calls[0]?.params as { data: string } | undefined;
    // 違ったときに 28 MB の差分を出さないよう、比べた結果だけを確かめる
    expect(got?.data === data).toBe(true);
    expect(longest).toBeLessThan(400_000);
  });

  test("上限はバイト数で見て、超えた要求は送らず、接続は切らない", async () => {
    const c = await w.online();
    const e = await outcome(c.call("send", { text: "あ".repeat(maxMessageBytes / 3) }));
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as Error).message).toBe("入力が正しくありません: 一度に送れるのは 64 MB までです");
    expect(await c.call("tree", undefined)).toEqual({ ok: true, value: "tree" });
    expect(w.states).toEqual(["connecting", "online 1"]);
  });

  test("大きすぎる返事は、状態を変えるなら unknown_outcome、読むだけならエラーにし、接続は切らない", async () => {
    const c = await w.online();
    w.endpoint.answer = () => Promise.resolve("x".repeat(maxMessageBytes));
    expect(await outcome(c.call("send", {}))).toBeInstanceOf(UnknownOutcomeError);
    const e = await outcome(c.call("timeline", {}));
    expect((e as Error).message).toBe("いまの状態ではできません: データが大きすぎて受け取れません");
    expect(w.states).toEqual(["connecting", "online 1"]);
  });
});

describe("生存確認とつなぎ直し", () => {
  test("何も流れなくても、互いに生きていればつながり続ける", async () => {
    await w.online();
    await w.clock.advance(10 * minute);
    expect(w.states).toEqual(["connecting", "online 1"]);
  });

  test("45 秒届かなければ切り、つなぎ直す", async () => {
    await w.online();
    w.tap.down = () => [];
    await w.clock.advance(45_000 - 1);
    expect(w.states).toHaveLength(2);
    w.tap = {};
    await w.clock.advance(1);
    expect(w.states).toEqual(["connecting", "online 1", "connecting 1"]);
    await w.clock.advance(1000);
    expect(w.states.at(-1)).toBe("online 1");
  });

  test("短い切断でも connecting と online を 1 回ずつ知らせる", async () => {
    await w.online();
    w.cut();
    await w.clock.advance(1000);
    expect(w.states).toEqual(["connecting", "online 1", "connecting 1", "online 1"]);
  });

  test("つなぎ直しの間隔を 1 秒から 30 秒まで延ばし、offline は 1 回だけ知らせる", async () => {
    await w.online();
    w.reachable = false;
    w.cut();
    const at: number[] = [];
    let seen = w.dials;
    for (let s = 1; s <= 121; s++) {
      await w.clock.advance(1000);
      if (w.dials > seen) at.push(s);
      seen = w.dials;
    }
    expect(at).toEqual([1, 3, 7, 15, 31, 61, 91, 121]);
    expect(w.states).toEqual(["connecting", "online 1", "connecting 1", "offline 1"]);
  });

  test("断られたあとも試し続け、届かない間も denied のままにし、許されればつながる", async () => {
    const c = w.connector();
    c.start();
    await settle();
    w.reachable = false;
    await w.clock.advance(5 * minute);
    expect(w.states).toEqual(["connecting", "denied"]);
    w.reachable = true;
    w.allow();
    await w.clock.advance(30_000);
    expect(w.states).toEqual(["connecting", "denied", "online 1"]);
  });

  test("retryNow は待たずに試す。スリープのあとは、黙ったままの接続にすぐ気づく", async () => {
    w.reachable = false;
    const c = await w.online();
    await w.clock.advance(20_000);
    w.reachable = true;
    c.retryNow();
    await settle();
    expect(w.states.at(-1)).toBe("online 1");
    w.clock.sleep(minute);
    c.retryNow();
    expect(w.states.at(-1)).toBe("connecting 1");
  });

  test("通信路が開かないまま 10 秒たったらあきらめ、あとから開いたものは閉じる", async () => {
    const { client, server } = channels();
    let closed = false;
    server.onClose(() => (closed = true));
    let open = (): void => {};
    const c = w.connector({ dialer: { dial: () => new Promise((r) => (open = () => r(client))) } });
    c.start();
    await w.clock.advance(10_000);
    expect(w.states).toEqual(["connecting", "offline"]);
    open();
    await settle();
    expect(closed).toBe(true);
    c.close();
  });

  test("同じ相手が新しくつないだら、残っていた古い接続を切る", async () => {
    await w.online();
    const second = w.connector({ onState: () => {} });
    second.start();
    await settle();
    expect([w.endpoint.opened, w.endpoint.closed]).toEqual([2, 1]);
    second.close();
  });
});

test("確かめない通信路(WSL)では、操作を限らずに同じ送り直しが効く", async () => {
  const receipts = new Receipts(w.clock);
  const dialer = {
    dial: () => {
      const { client, server } = channels(w.tap);
      const greeting = { version: "1", boot: "wsl" };
      void serveTrusted(server, { endpoint: w.endpoint, receipts, clock: w.clock, greeting });
      w.cut = () => client.close();
      return Promise.resolve(client);
    },
  };
  const c = w.connector({
    dialer,
    restricted: false,
    authenticate: () => Promise.resolve({ ok: true, codec: plainCodec }),
  });
  c.start();
  await settle();
  w.tap.down = () => [];
  const got = c.call("setSandbox", { name: "日本語", on: false });
  await settle();
  w.tap = {};
  w.cut();
  await w.clock.advance(1000);
  expect(await got).toEqual({ ok: true, value: "setSandbox" });
  expect(w.endpoint.calls).toEqual([{ method: "setSandbox", params: { name: "日本語", on: false } }]);
  c.close();
});
