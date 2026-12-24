import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Adapter } from "../app/session/cli";
import * as sessiontest from "../app/session/sessiontest/fake";
import * as fspath from "../domain/fspath/fspath";
import * as task from "../domain/task/task";
import { type Composed, compose, type Host, probeTimeoutMs, type System, versionTimeoutMs } from "./compose";
import type { NotificationClick, NotificationOptions } from "./notifier";
import type { Messages } from "./publisher";

// Go に無いテスト: Go の main.go にはテストが無い。TS は Electrobun に触れるもの(Host)と、
// 利用者の環境に触れるもの(System: ログ、ログインシェル、状態の置き場所、ghq、claude)を差し替えて組み立てる。
// 状態の置き場所は一時ディレクトリにし、本物の claude は起動しない。

let dir: string;
let composed: Composed | undefined;
const spies: Mock<(...args: unknown[]) => void>[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tsumugi-compose-"));
  for (const m of ["info", "warn", "error"] as const) spies.push(spyOn(console, m).mockImplementation(() => {}));
});

afterEach(async () => {
  await composed?.shutdown.run();
  await composed?.refreshed;
  composed = undefined;
  for (const s of spies.splice(0)) s.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

type Sent = { name: keyof Messages; payload: unknown };

// FakeHost は Electrobun の偽物。出した通知、前に出した回数、画面へ送ったものを残す。
function fakeHost() {
  const shown: NotificationOptions[] = [];
  const sent: Sent[] = [];
  const badges: string[] = [];
  const clicks: ((c: NotificationClick) => void)[] = [];
  let fronted = 0;
  const host: Host = {
    notifications: {
      showNotification: (o) => {
        shown.push(o);
        return o.id;
      },
      onNotificationClick: (cb) => {
        clicks.push(cb);
        return () => {};
      },
    },
    dock: {
      setBadge: (label) => {
        badges.push(label);
        return true;
      },
    },
    focused: () => false,
    bringToFront: () => {
      fronted++;
    },
    send: (name, payload) => {
      sent.push({ name, payload });
    },
    pickFolder: async () => [],
    openExternal: () => true,
  };
  return { host, shown, sent, badges, clicks, fronted: () => fronted };
}

// fakeSystem は一時ディレクトリを置き場所にし、claude をフェイクにした System。calls に呼ばれた順を残す。
function fakeSystem(over: Partial<System> = {}) {
  const calls: string[] = [];
  const cli = new sessiontest.Adapter(new sessiontest.Watch());
  const sys: System = {
    startLog: () => {
      calls.push("startLog");
    },
    importEnv: async () => {
      calls.push("importEnv");
    },
    appSupportDir: () => {
      calls.push("appSupportDir");
      return fspath.newAbs(dir);
    },
    ghqRoot: async () => {
      calls.push("ghqRoot");
      throw new Error("ghq: not found");
    },
    cli,
    checkVersion: async () => {
      calls.push("checkVersion");
      return { warning: "" };
    },
    ...over,
  };
  return { sys, calls, cli };
}

async function build(over: Partial<System> = {}) {
  const h = fakeHost();
  const s = fakeSystem(over);
  composed = await compose(h.host, s.sys);
  return { ...h, ...s, c: composed };
}

describe("compose", () => {
  test("Go の main.go と同じ順に始め、同梱のプラグインを状態の置き場所に置く", async () => {
    const h = fakeHost();
    const s = fakeSystem();
    const plugin = path.join(dir, "claude-plugin", ".claude-plugin", "plugin.json");
    // コマンドの一覧の取り直しは pluginDir を使うので、呼ばれた時点でプラグインが置いてあることも残す
    spyOn(s.cli, "commands").mockImplementation(async () => {
      s.calls.push(`commands(プラグイン${existsSync(plugin) ? "あり" : "なし"})`);
      return { ok: false };
    });
    composed = await compose(h.host, s.sys);
    expect(s.calls).toEqual([
      "startLog",
      "importEnv",
      "appSupportDir",
      "ghqRoot",
      "checkVersion",
      "commands(プラグインあり)",
    ]);
    expect(existsSync(path.join(dir, "claude-plugin", ".claude-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(path.join(dir, "claude-plugin.manifest.json"))).toBe(true);
  });

  test("tree は空の一覧を返す", async () => {
    const { c } = await build();
    expect(await c.handlers.tree(undefined)).toEqual({ ok: true, value: [] });
  });

  test("ghq が無ければ、置き場所の候補は空", async () => {
    const { c } = await build();
    expect(await c.handlers.suggestedRepoRoot(undefined)).toEqual({ ok: true, value: "" });
  });

  test("ghq root を置き場所の候補にする", async () => {
    const { c } = await build({ ghqRoot: async () => fspath.newAbs(path.join(dir, "ghq")) });
    expect(await c.handlers.suggestedRepoRoot(undefined)).toEqual({ ok: true, value: path.join(dir, "ghq") });
  });

  test("起動時の警告が warnings に出る", async () => {
    const { c } = await build({
      startLog: () => {
        throw new Error("ログのディレクトリを作れません: 権限がありません");
      },
      checkVersion: async () => {
        throw new Error("claude --version: exec: \"claude\": executable file not found in $PATH");
      },
    });
    expect(await c.handlers.warnings(undefined)).toEqual({
      ok: true,
      value: [
        "ログをファイルに残せません: ログのディレクトリを作れません: 権限がありません",
        'Claude Code（claude）を実行できませんでした。インストールされていて PATH が通っているかを確かめてください: claude --version: exec: "claude": executable file not found in $PATH',
      ],
    });
  });

  test("版が違うときの警告も warnings に出る", async () => {
    const { c } = await build({ checkVersion: async () => ({ warning: "動作を確認した Claude Code は 2.1.358 です" }) });
    expect(await c.handlers.warnings(undefined)).toEqual({
      ok: true,
      value: ["動作を確認した Claude Code は 2.1.358 です"],
    });
  });

  test("版の確かめが終わる前に compose が戻る", async () => {
    // 答えない claude でも窓を出せるよう、compose は版の確かめを待たない
    let asked = false;
    await build({
      checkVersion: () => {
        asked = true;
        return new Promise(() => {});
      },
    });
    expect(asked).toBe(true);
  });

  test("warnings は版の確かめを待って、その警告を返す", async () => {
    let fail: (e: Error) => void = () => {};
    const { c } = await build({
      checkVersion: () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    });
    const got = c.handlers.warnings(undefined);
    fail(new Error("claude --version: exit status 1"));
    expect(await got).toEqual({
      ok: true,
      value: [
        "Claude Code（claude）を実行できませんでした。インストールされていて PATH が通っているかを確かめてください: claude --version: exit status 1",
      ],
    });
  });

  test("版の確かめの上限は 10 秒、コマンドの一覧の取り直しの上限は 30 秒", async () => {
    expect(versionTimeoutMs).toBe(10_000);
    expect(probeTimeoutMs).toBe(30_000);
    let got: AbortSignal | undefined;
    await build({
      checkVersion: async (signal) => {
        got = signal;
        return { warning: "" };
      },
    });
    expect(got?.aborted).toBe(false);
  });

  test("コマンドの一覧を、状態の置き場所で、同梱のプラグインを付けて取り直す", async () => {
    const h = fakeHost();
    const s = fakeSystem();
    const probe = spyOn(s.cli, "commands");
    composed = await compose(h.host, s.sys);
    await composed.refreshed;
    expect(probe).toHaveBeenCalledTimes(1);
    // フェイクの commands は引数を取らないので、本物の Adapter の引数の形として読む
    const [opts, signal] = (probe.mock.calls[0] ?? []) as unknown as Partial<Parameters<Adapter["commands"]>>;
    expect(opts?.cwd.toString()).toBe(dir);
    expect(opts?.pluginDir.toString()).toBe(path.join(dir, "claude-plugin"));
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  test("終えると stopAll が呼ばれ、そのあとの send は claude を起動しない", async () => {
    const { c, cli } = await build();
    const stopAll = spyOn(c.sessions, "stopAll");
    try {
      await c.shutdown.run();
      expect(stopAll).toHaveBeenCalledTimes(1);
      expect(await c.handlers.send({ agentId: "0193f3a0-0000-7000-8000-000000000002", text: "直して" })).toEqual({
        ok: false,
        error: { code: "conflict", message: "アプリを終えています" },
      });
      expect(cli.starts()).toEqual([]);
    } finally {
      stopAll.mockRestore();
    }
  });

  test("start のあと、押された通知で窓を前に出し、attentionOpen を送る", async () => {
    const { c, clicks, sent, fronted } = await build();
    expect(clicks).toHaveLength(0);
    c.start();
    expect(clicks).toHaveLength(1);
    const data = {
      taskId: "0193f3a0-0000-7000-8000-000000000001",
      agentId: "0193f3a0-0000-7000-8000-000000000002",
      requestId: "r1",
    };
    clicks[0]?.({ id: "n1", data, actionIdentifier: "" });
    expect(fronted()).toBe(1);
    expect(sent).toEqual([{ name: "attentionOpen", payload: data }]);
  });

  test("start のあとのイベントは画面に送り、終えたあとは送らない", async () => {
    const { c, sent } = await build();
    const taskChanged = { type: "TaskChanged", task: task.parseID("0193f3a0-0000-7000-8000-000000000001") } as const;
    // start の前(窓ができる前)は捨てる
    c.publisher.publish(taskChanged);
    expect(sent).toEqual([]);
    c.start();
    c.publisher.publish(taskChanged);
    expect(sent).toEqual([{ name: "taskChanged", payload: { taskId: "0193f3a0-0000-7000-8000-000000000001" } }]);
    await c.shutdown.run();
    c.publisher.publish(taskChanged);
    expect(sent).toHaveLength(1);
  });

  test("状態の置き場所が分からなければ投げる", async () => {
    const h = fakeHost();
    const s = fakeSystem({
      appSupportDir: () => {
        throw new Error("ホームディレクトリが分かりません: $HOME is not defined");
      },
    });
    await expect(compose(h.host, s.sys)).rejects.toThrow("ホームディレクトリが分かりません");
  });
});
