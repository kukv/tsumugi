import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { captureLogs, FakeClock } from "../../app/remote/helpers.test";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import type * as task from "../../domain/task/task";
import * as workspace from "../../domain/workspace/workspace";
import * as fspathtest from "../../fspathtest/fspathtest";
import * as filestore from "../../infra/filestore/filestore";
import type { MachineView } from "../../rpc/remote";
import type { Result, TsumugiRPC } from "../../rpc/schema";
import * as timelinetest from "../../timelinetest/timelinetest";
import { type Composed, compose } from "../compose";
import type { Link } from "../core";
import { fakeHost, fakeSystem, leadTask } from "../helpers.test";
import { login, Net } from "./helpers.test";
import type { Distros, Machines } from "./ports";
import type { RemoteSystem } from "./system";

// 2 台の PC のコアを偽の通信路でつなぎ、手元の画面の受け手から通す。
// 署名、保存、コアは本物で、scrypt、時計、通信路、claude だけが偽物。

let root: string;
let net: Net;
let running: Composed[];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tsumugi-remote-link-"));
  net = new Net();
  running = [];
});
afterEach(async () => {
  await Promise.all(
    running.map(async (c) => {
      await c.shutdown.run();
      await c.refreshed;
    }),
  );
  rmSync(root, { recursive: true, force: true });
});

// 片づけのログも受けるよう、片づけのあとで戻す
const logs = captureLogs();

// ファイルの読み書きを挟むので、進み終えるのを条件で待つ
async function until(what: string, ok: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`待っても起きない: ${what}`);
}

function value<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

type Tree = Extract<TsumugiRPC["bun"]["requests"]["tree"]["response"], { ok: true }>["value"];

type Options = {
  over?: Partial<RemoteSystem>;
  task?: task.Task;
  wsl?: (machines: Machines) => Link & Distros;
};

async function start(name: string, opts: Options = {}) {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  if (opts.task !== undefined) {
    const { store } = filestore.open(fspath.newAbs(dir));
    await store.workspaces().save(workspace.open(opts.task.workspace, fspathtest.abs("/ws/alpha"), []));
    await store.tasks().save(opts.task);
  }
  const clock = new FakeClock();
  const host = fakeHost();
  const { sys, cli } = fakeSystem(dir);
  const app = await compose(host.host, sys, net.system(name, dir, { clock, ...opts.over }), opts.wsl);
  app.start();
  running.push(app);
  const h = app.handlers;
  const machines = async (): Promise<MachineView[]> => value(await h.machines(undefined));
  return { ...host, app, h, cli, clock, dir, machines };
}

type PC = Awaited<ReturnType<typeof start>>;

// server を受け付けオンにし、client からペアリングする。相手の ID を返す。
async function pair(client: PC, server: PC, host: string): Promise<string> {
  value(await server.h.setRemoteAccess({ on: true }));
  const { code } = value(await server.h.startPairing(undefined));
  const before = new Set((await client.machines()).map((m) => m.id));
  value(await client.h.pairMachine({ host, code }));
  const id = (await client.machines()).find((m) => !before.has(m.id))?.id ?? "";
  await until("つながる", async () => (await stateOf(client, id)) === "online");
  return id;
}

const stateOf = async (pc: PC, id: string) => (await pc.machines()).find((m) => m.id === id)?.state;

const remoteTree = async (pc: PC, machine: string): Promise<Tree> =>
  value(await pc.h.remoteCall({ machine, method: "tree", params: undefined })) as Tree;

describe("別の PC", () => {
  test("ペアリングすると一覧に出て、タスクの一覧と送信が相手の PC に届く", async () => {
    const lead = leadTask();
    // 送るときに作業ツリーの git を読むので、リポを選んでいないタスクにする
    const { o } = lead;
    const tk = lead.tk.with({ agents: [], checkouts: [] });
    const [mac, win] = [await start("mac"), await start("win", { task: tk })];
    const id = await pair(mac, win, "win");
    expect(await mac.machines()).toEqual([
      { id: "local", kind: "local", name: "mac", via: "", state: "online", version: "1" },
      { id, kind: "remote", name: "win", via: "", state: "online", version: "1" },
    ]);
    expect(value(await win.h.remoteSettings(undefined))).toMatchObject({
      ready: true,
      on: true,
      problem: "",
      peers: [{ name: "mac" }],
    });
    expect(mac.sent).toContainEqual({ name: "machineChanged", payload: { id } });

    expect((await remoteTree(mac, id)).flatMap((w) => w.tasks.map((t) => t.id))).toEqual([tk.id.toString()]);
    // 手元の一覧には混ざらない
    expect(value(await mac.h.tree(undefined))).toEqual([]);

    const params = { agentId: o.id.toString(), text: "直して", attachments: [] };
    expect(await mac.h.remoteCall({ machine: id, method: "send", params })).toMatchObject({ ok: true });
    await until("相手の claude が動く", () => win.cli.starts().length === 1);
    expect(mac.cli.starts()).toEqual([]);
  });

  test("相手が返した失敗を包み直さず、許していない操作と知らない PC は断る", async () => {
    const [mac, win] = [await start("mac"), await start("win")];
    const id = await pair(mac, win, "win.example.ts.net");
    const send = { agentId: "0193f3a0-0000-7000-8000-0000000000ff", text: "x", attachments: [] };
    expect(await mac.h.remoteCall({ machine: id, method: "send", params: send })).toEqual(await win.h.send(send));
    expect(
      await mac.h.remoteCall({ machine: id, method: "setSandbox", params: { name: "alpha", on: false } }),
    ).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await mac.h.remoteCall({ machine: "x", method: "tree", params: undefined })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  test("相手のイベントを画面へ送り、通知に PC の名前を付け、件数を手元と合計する", async () => {
    const { tk, a } = leadTask();
    const [mac, win] = [await start("mac", { task: tk }), await start("win", { task: tk })];
    const id = await pair(mac, win, "win");
    mac.sent.length = 0;
    const ask = (requestID: string) =>
      ({
        type: "AgentEventAppended",
        agent: a.id,
        event: timelinetest.event({ kind: "permission_request", requestID, toolName: "Bash" }),
      }) as const;
    win.app.publisher.publish(ask("r1"));
    await until("件数が付く", () => mac.badges.at(-1) === "1");
    expect(mac.sent).toContainEqual({
      name: "remoteEvent",
      payload: {
        machine: id,
        name: "agentEvent",
        payload: { agentId: a.id.toString(), kind: "permission_request" },
      },
    });
    await until("通知が出る", () => mac.shown.length === 1);
    const [shown] = mac.shown;
    expect(shown?.title).toStartWith("win: ");
    const data = { taskId: tk.id.toString(), agentId: a.id.toString(), requestId: "r1" };
    expect(shown?.data).toEqual({ ...data, machine: id });

    // 同じ ID の確認が手元にもあっても、別の通知になり、件数は足される
    mac.app.publisher.publish(ask("r1"));
    await until("合計になる", () => mac.badges.at(-1) === "2");
    await until("手元の通知も出る", () => mac.shown.length === 2);
    expect(mac.shown[1]?.id).not.toBe(shown?.id);
    expect(mac.shown[1]?.data).toEqual(data);

    // 押された通知は、その PC の確認を開く
    mac.sent.length = 0;
    const click = (n: number) =>
      mac.clicks[0]?.({ id: "n", data: JSON.parse(JSON.stringify(mac.shown[n]?.data)), actionIdentifier: "" });
    click(0);
    click(1);
    expect(mac.fronted()).toBe(2);
    expect(mac.sent).toEqual([
      { name: "remoteAttentionOpen", payload: { machine: id, ...data } },
      { name: "attentionOpen", payload: data },
    ]);

    // 切れた PC の件数は外し、つながり直せば相手の今の件数に戻る
    net.cut();
    await until("外れる", () => mac.badges.at(-1) === "1");
    await mac.clock.advance(1000);
    await until("戻る", () => mac.badges.at(-1) === "2");

    // 外した PC の通知を押しても、窓を前に出すだけ
    value(await mac.h.removeMachine({ id }));
    await until("外れる", () => mac.badges.at(-1) === "1");
    mac.sent.length = 0;
    click(0);
    expect(mac.fronted()).toBe(3);
    expect(mac.sent).toEqual([]);
  });

  test("切れたら送らずに unavailable を返し、窓が前に来たら待たずにつなぎ直す", async () => {
    const [mac, win] = [await start("mac"), await start("win")];
    const id = await pair(mac, win, "win");
    net.exposed.delete("win");
    net.cut();
    await until("切れる", async () => (await stateOf(mac, id)) === "connecting");
    await mac.clock.advance(1000);
    await until("オフライン", async () => (await stateOf(mac, id)) === "offline");
    expect(await mac.h.remoteCall({ machine: id, method: "tree", params: undefined })).toEqual({
      ok: false,
      error: { code: "unavailable", message: "接続が切れているため、実行できません" },
    });
    net.exposed.add("win");
    mac.focus();
    await until("つながり直す", async () => (await stateOf(mac, id)) === "online");
    expect(await remoteTree(mac, id)).toEqual([]);
  });

  test("許可を取り消されると切れて、denied になる", async () => {
    const [mac, win] = [await start("mac"), await start("win")];
    const id = await pair(mac, win, "win");
    const [peer] = value(await win.h.remoteSettings(undefined)).peers;
    value(await win.h.revokePeer({ id: peer?.id ?? "" }));
    expect(value(await win.h.remoteSettings(undefined)).peers).toEqual([]);
    await until("切れる", async () => (await stateOf(mac, id)) !== "online");
    await mac.clock.advance(1000);
    await until("断られる", async () => (await stateOf(mac, id)) === "denied");
  });

  test("外すと一覧から消え、開き直してもつながない。外さなければ開き直すとつながる", async () => {
    const win = await start("win");
    const first = await start("mac");
    const id = await pair(first, win, "win");
    await first.app.shutdown.run();
    const second = await start("mac");
    await until("つながる", async () => (await stateOf(second, id)) === "online");
    value(await second.h.removeMachine({ id }));
    expect(await second.machines()).toHaveLength(1);
    await second.app.shutdown.run();
    const third = await start("mac");
    value(await third.h.remoteSettings(undefined));
    expect(await third.machines()).toHaveLength(1);
  });

  test("同じ名前のワークスペースと同じ ID のタスクが 2 台にあっても混ざらない", async () => {
    const { tk } = leadTask();
    const mac = await start("mac");
    const [win, nas] = [await start("win", { task: tk }), await start("nas", { task: tk })];
    const [w, n] = [await pair(mac, win, "win"), await pair(mac, nas, "nas")];
    const rename = { taskId: tk.id.toString(), title: "win だけ" };
    expect(await mac.h.remoteCall({ machine: w, method: "renameTask", params: rename })).toMatchObject({ ok: true });
    const titles = async (id: string) => JSON.stringify(await remoteTree(mac, id));
    expect(await titles(w)).toContain("win だけ");
    expect(await titles(n)).not.toContain("win だけ");
    await until("イベントが届く", () => mac.sent.some((s) => s.name === "remoteEvent"));
    const from = mac.sent.flatMap((s) =>
      s.name === "remoteEvent" ? [(s.payload as { machine: string }).machine] : [],
    );
    expect(new Set(from)).toEqual(new Set([w]));
  });

  test("利用者名が付いていない接続は、ペアリングも通常の接続も断る", async () => {
    const [mac, win] = [await start("mac"), await start("win")];
    const id = await pair(mac, win, "win");
    net.login = undefined;
    const { code } = value(await win.h.startPairing(undefined));
    expect(await mac.h.pairMachine({ host: "win", code })).toMatchObject({ ok: false, error: { code: "conflict" } });
    net.cut();
    await until("切れる", async () => (await stateOf(mac, id)) !== "online");
    await mac.clock.advance(1000);
    await until("断られる", async () => (await stateOf(mac, id)) === "denied");
  });

  test("鍵、コード、利用者名、会話の中身をログに残さない", async () => {
    const { tk, a } = leadTask();
    const [mac, win] = [await start("mac"), await start("win", { task: tk })];
    value(await win.h.setRemoteAccess({ on: true }));
    const { code } = value(await win.h.startPairing(undefined));
    await mac.h.pairMachine({ host: "win", code: "AAAAAAAA" });
    value(await mac.h.pairMachine({ host: "win", code }));
    const id = (await mac.machines())[1]?.id ?? "";
    await until("つながる", async () => (await stateOf(mac, id)) === "online");
    const params = { agentId: a.id.toString(), text: "ひみつの本文", attachments: [] };
    await mac.h.remoteCall({ machine: id, method: "send", params });
    expect(logs()).toContain("PC につながりました");
    for (const secret of [code, login, "ひみつの本文", "privateKey"]) expect(logs()).not.toContain(secret);
  });
});

describe("受け付け", () => {
  test("使わなければ、何も書かず、待ち受けず、tailscale も流さない", async () => {
    const mac = await start("mac");
    expect(await mac.machines()).toHaveLength(1);
    expect(value(await mac.h.remoteSettings(undefined))).toEqual({
      ready: true,
      on: false,
      problem: "",
      peers: [],
      distros: [],
    });
    await mac.app.shutdown.run();
    expect(existsSync(path.join(mac.dir, "remote"))).toBe(false);
    expect([net.commands, net.listens]).toEqual([0, 0]);
    expect(mac.sent).toEqual([]);
  });

  test("使えない版では conflict と理由を返し、一覧と設定は成功する", async () => {
    const mac = await start("mac", { over: { accessReleased: false } });
    expect(await mac.h.setRemoteAccess({ on: true })).toEqual({
      ok: false,
      error: { code: "conflict", message: "いまの状態ではできません: この版では、まだ受け付けをオンにできません" },
    });
    expect(await mac.h.startPairing(undefined)).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await mac.machines()).toHaveLength(1);
    expect(value(await mac.h.remoteSettings(undefined))).toMatchObject({ ready: false, on: false });
    expect([net.commands, net.listens]).toEqual([0, 0]);
  });

  test("Tailscale が無ければオンにできず、理由を返す。一覧と設定は成功する", async () => {
    const missing = async (): Promise<never> => {
      throw new ConflictError("Tailscale が見つかりません。インストールしてください");
    };
    const mac = await start("mac", { over: { expose: missing, unexpose: missing, fullName: missing } });
    for (const r of [
      await mac.h.setRemoteAccess({ on: true }),
      await mac.h.pairMachine({ host: "win", code: "ABCDEFGH" }),
    ]) {
      expect(r).toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(JSON.stringify(r)).toContain("Tailscale が見つかりません");
    }
    expect(await mac.machines()).toHaveLength(1);
    expect(value(await mac.h.remoteSettings(undefined))).toMatchObject({ on: false, problem: "" });
  });

  test("オンのまま終えると公開を消し、次の起動で公開できなければ理由を出して試し直す", async () => {
    const first = await start("win");
    value(await first.h.setRemoteAccess({ on: true }));
    expect([...net.exposed]).toEqual(["win"]);
    await first.app.shutdown.run();
    expect([...net.exposed]).toEqual([]);

    let ready = false;
    const second = await start("win", {
      over: {
        expose: async (mark) => {
          if (!ready) throw new ConflictError("Tailscale につながっていません");
          await mark();
          net.exposed.add("win");
        },
      },
    });
    const settings = async () => value(await second.h.remoteSettings(undefined));
    await until("理由が出る", async () => (await settings()).problem !== "");
    expect(await settings()).toMatchObject({
      on: true,
      problem: "いまの状態ではできません: Tailscale につながっていません",
    });
    expect(await second.h.startPairing(undefined)).toMatchObject({ ok: false, error: { code: "conflict" } });
    ready = true;
    await until("公開する", async () => {
      await second.clock.advance(30_000);
      return (await settings()).problem === "";
    });
    value(await second.h.startPairing(undefined));
  });

  test("エージェントの停止が終わらなくても、先に公開を消す", async () => {
    const win = await start("win");
    value(await win.h.setRemoteAccess({ on: true }));
    const gate = Promise.withResolvers<void>();
    const stopAll = spyOn(win.app.sessions, "stopAll").mockImplementation(() => gate.promise);
    try {
      const closing = win.app.shutdown.run();
      await until("公開が消える", () => net.exposed.size === 0);
      gate.resolve();
      await closing;
    } finally {
      stopAll.mockRestore();
    }
  });

  test("オフにすると、つながっている PC を切る", async () => {
    const [mac, win] = [await start("mac"), await start("win")];
    const id = await pair(mac, win, "win");
    value(await win.h.setRemoteAccess({ on: false }));
    await until("切れる", async () => (await stateOf(mac, id)) !== "online");
    expect([...net.exposed]).toEqual([]);
    expect(await win.h.startPairing(undefined)).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  test("保存データが壊れていても、一覧と設定は成功し、操作は理由を返す", async () => {
    mkdirSync(path.join(root, "mac", "remote"), { recursive: true });
    writeFileSync(path.join(root, "mac", "remote", "peers.json"), "壊れた");
    const mac = await start("mac");
    expect(await mac.machines()).toHaveLength(1);
    const settings = value(await mac.h.remoteSettings(undefined));
    expect(settings.on).toBe(false);
    expect(settings.problem).toContain("リモート接続の設定を読めません");
    expect(await mac.h.setRemoteAccess({ on: true })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(value(await mac.h.tree(undefined))).toEqual([]);
  });
});

describe("WSL", () => {
  test("部品が無ければ not_found、あれば一覧に出し、投げたドメインエラーをそのまま返す", async () => {
    const without = await start("mac");
    expect(await without.h.setDistro({ name: "Ubuntu", on: true })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });

    const win = await start("win", {
      wsl: (machines) => ({
        start: () => {
          machines.add({
            id: "wsl:Ubuntu",
            kind: "wsl",
            name: "Ubuntu",
            dialer: { dial: () => new Promise(() => {}) },
            authenticate: async () => ({ ok: false, reason: "closed" }),
            restricted: false,
            dialLimitMs: 60_000,
          });
        },
        close: async () => {},
        list: async () => [{ name: "Ubuntu", on: true }],
        set: async () => {
          throw new ConflictError("WSL を更新してください");
        },
      }),
    });
    expect((await win.machines())[1]).toMatchObject({ id: "wsl:Ubuntu", kind: "wsl", state: "connecting" });
    expect(value(await win.h.remoteSettings(undefined)).distros).toEqual([{ name: "Ubuntu", on: true }]);
    expect(await win.h.setDistro({ name: "Ubuntu", on: false })).toEqual({
      ok: false,
      error: { code: "conflict", message: "いまの状態ではできません: WSL を更新してください" },
    });
    // つなぐ上限は相手ごと
    await win.clock.advance(59_000);
    expect(await stateOf(win, "wsl:Ubuntu")).toBe("connecting");
    await win.clock.advance(1000);
    expect(await stateOf(win, "wsl:Ubuntu")).toBe("offline");
  });
});
