import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Adapter } from "../app/session/cli";
import * as fspath from "../domain/fspath/fspath";
import * as task from "../domain/task/task";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import * as filestore from "../infra/filestore/filestore";
import { type Composed, compose, type Host } from "./compose";
import type { Link, System } from "./core";
import { fakeSystem, soloTask } from "./helpers.test";
import type { NotificationClick, NotificationOptions } from "./notifier";
import type { Messages } from "./publisher";

// Electrobun に触れるもの(Host)と、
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
    openPath: () => true,
  };
  return { host, shown, sent, badges, clicks, fronted: () => fronted };
}

async function build(over: Partial<System> = {}) {
  const h = fakeHost();
  const s = fakeSystem(dir, over);
  composed = await compose(h.host, s.sys);
  return { ...h, ...s, c: composed };
}

describe("compose", () => {
  test("決まった順に始め、同梱のプラグインを状態の置き場所に置く", async () => {
    const h = fakeHost();
    const s = fakeSystem(dir);
    const plugin = path.join(dir, "claude-plugin", ".claude-plugin", "plugin.json");
    // 一覧の取り直しは pluginDir を使うので、呼ばれた時点でプラグインが置いてあることも残す
    spyOn(s.cli, "catalog").mockImplementation(async () => {
      s.calls.push(`catalog(プラグイン${existsSync(plugin) ? "あり" : "なし"})`);
      return undefined;
    });
    composed = await compose(h.host, s.sys);
    expect(s.calls).toEqual([
      "startLog",
      "importEnv",
      "appSupportDir",
      "ghqRoot",
      "checkVersion",
      "catalog(プラグインあり)",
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
        throw new Error('claude --version: exec: "claude": executable file not found in $PATH');
      },
    });
    expect(await c.handlers.warnings(undefined)).toEqual({
      ok: true,
      value: [
        "ログをファイルに残せません: ログのディレクトリを作れません: 権限がありません",
        'Claude Code（claude）を実行できません。インストールと PATH を確認してください: claude --version: exec: "claude": executable file not found in $PATH',
      ],
    });
  });

  test("版が違うときの警告も warnings に出る", async () => {
    const { c } = await build({
      checkVersion: async () => ({ warning: "動作を確認した Claude Code は 2.1.358 です" }),
    });
    expect(await c.handlers.warnings(undefined)).toEqual({
      ok: true,
      value: ["動作を確認した Claude Code は 2.1.358 です"],
    });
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
        "Claude Code（claude）を実行できません。インストールと PATH を確認してください: claude --version: exit status 1",
      ],
    });
  });

  test("コマンドとモデルの一覧を、状態の置き場所で、同梱のプラグインを付けて取り直す", async () => {
    const h = fakeHost();
    const s = fakeSystem(dir);
    const probe = spyOn(s.cli, "catalog");
    composed = await compose(h.host, s.sys);
    await composed.refreshed;
    expect(probe).toHaveBeenCalledTimes(1);
    // フェイクの catalog は引数を取らないので、本物の Adapter の引数の形として読む
    const [opts, signal] = (probe.mock.calls[0] ?? []) as unknown as Partial<Parameters<Adapter["catalog"]>>;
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
      expect(
        await c.handlers.send({ agentId: "0193f3a0-0000-7000-8000-000000000002", text: "直して", attachments: [] }),
      ).toEqual({
        ok: false,
        error: { code: "conflict", message: "アプリを終了しています" },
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

  test("外の相手とつなぐ部品は、手元の画面をつないだあとに始める", async () => {
    const h = fakeHost();
    const publishOnStart: Link = {
      start: (core) =>
        core.publisher.publish({ type: "TaskChanged", task: task.parseID("0193f3a0-0000-7000-8000-000000000001") }),
      close: async () => {},
    };
    composed = await compose(h.host, fakeSystem(dir).sys, [publishOnStart]);
    composed.start();
    expect(h.sent.map((s) => s.name)).toEqual(["taskChanged"]);
  });

  test("状態の置き場所が分からなければ投げる", async () => {
    const h = fakeHost();
    const s = fakeSystem(dir, {
      appSupportDir: () => {
        throw new Error("ホームディレクトリが分かりません: $HOME is not defined");
      },
    });
    await expect(compose(h.host, s.sys)).rejects.toThrow("ホームディレクトリが分かりません");
  });

  test("起動のときに、今あるソロのタスクをリード付きに移し、引き継ぎを溜める(起動はしない)", async () => {
    const { tk, a } = soloTask();
    await filestore.open(fspath.newAbs(dir)).store.tasks().save(tk);
    const { c, cli } = await build();
    // 保存したものを読み直す
    const got = await filestore.open(fspath.newAbs(dir)).store.tasks().find(tk.id);
    expect(got.mode).toBe("lead");
    // 元のエージェントはリードにならず、そのまま agents に残る
    expect(got.agents).toEqual(tk.agents);
    const lead = got.members()[0]?.id.toString() ?? "";
    const leadLine = await c.handlers.timeline({ agentId: lead });
    if (!leadLine.ok) throw new Error("timeline が失敗した");
    expect(JSON.stringify(leadLine.value)).toContain("ソロ（利用者とエージェント tsumugi の直接の会話）から");
    const notice = await c.handlers.timeline({ agentId: a.id.toString() });
    if (!notice.ok) throw new Error("timeline が失敗した");
    expect(JSON.stringify(notice.value)).toContain("（宛先 `lead`）");
    // 溜めるだけで claude は起動しない
    expect(cli.starts()).toEqual([]);
  });

  test("壊れたタスクがあっても、残りのソロを移して一覧に出し、壊れたタスクは警告で知らせる", async () => {
    const { tk } = soloTask();
    const { store } = filestore.open(fspath.newAbs(dir));
    await store.workspaces().save(workspace.open(tk.workspace, fspathtest.abs("/ws/alpha"), []));
    await store.tasks().save(tk);
    const p = path.join(dir, "state.json");
    const st = JSON.parse(readFileSync(p, "utf8")) as { tasks: unknown[] };
    const broken = { id: 5, workspace: tk.workspace.toString(), name: "壊れた" };
    writeFileSync(p, JSON.stringify({ ...st, tasks: [broken, ...st.tasks] }));

    const { c } = await build();
    const tree = await c.handlers.tree(undefined);
    if (!tree.ok) throw new Error("tree が失敗した");
    expect(tree.value.flatMap((w) => w.tasks).map((t) => [t.id, t.agents[0]?.role])).toEqual([
      [tk.id.toString(), "lead"],
    ]);
    const warnings = await c.handlers.warnings(undefined);
    if (!warnings.ok) throw new Error("warnings が失敗した");
    expect(warnings.value).toHaveLength(1);
    expect(warnings.value[0]).toContain("次のタスクを表示していません: 『壊れた』（");
    // 移したときの保存でも、壊れた行は元のまま残る
    expect((JSON.parse(readFileSync(p, "utf8")) as { tasks: unknown[] }).tasks[0]).toEqual(broken);
  });
});
