import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as attentiontest from "../app/attention/attentiontest/fake";
import * as agent from "../domain/agent/agent";
import * as fspath from "../domain/fspath/fspath";
import * as task from "../domain/task/task";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import * as filestore from "../infra/filestore/filestore";
import * as timelinetest from "../timelinetest/timelinetest";
import type { Client } from "./connection";
import { type Core, composeCore, type Link, migrateSolo, unreadableWarnings } from "./core";
import { fakeSystem, soloTask } from "./helpers.test";
import type { Messages } from "./publisher";

// 窓(Host)を作らずにコアだけを組み立てる。状態の置き場所は一時ディレクトリにし、本物の claude は起動しない。

let dir: string;
let core: Core | undefined;
let logged: Mock<typeof console.error>;
const spies: Mock<(...args: unknown[]) => void>[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tsumugi-core-"));
  logged = spyOn(console, "error").mockImplementation(() => {});
  for (const m of ["info", "warn"] as const) spies.push(spyOn(console, m).mockImplementation(() => {}));
});

afterEach(async () => {
  await core?.shutdown.run();
  await core?.refreshed;
  core = undefined;
  logged.mockRestore();
  for (const s of spies.splice(0)) s.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

// fakeClient はつなぐ相手の偽物。送られたメッセージの名前と、通知とバッジの呼び出しを残す。
function fakeClient() {
  const sent: (keyof Messages)[] = [];
  const log = new attentiontest.Log();
  const client: Client = {
    send: (name) => {
      sent.push(name);
    },
    focused: () => false,
    notifier: new attentiontest.Notifier(log),
    badge: new attentiontest.Badge(log),
  };
  return { client, sent, log };
}

async function build(links: readonly Link[] = []) {
  const s = fakeSystem(dir);
  core = await composeCore(s.sys, links);
  return { ...s, core };
}

// saveTask はリードだけのタスクと、そのワークスペースを保存しておく。リポが無いので、起動に git は要らない。
async function saveTask() {
  const ws = workspace.open(workspace.newName("alpha"), fspathtest.abs("/ws/alpha"), []);
  const name = task.newName("feature/sso");
  const lead = agent.newLead(agent.newID(), task.dirFor(ws, name));
  const tk = task.createWithLead(task.newID(), ws, name, lead, []);
  const { store } = filestore.open(fspath.newAbs(dir));
  await store.workspaces().save(ws);
  await store.tasks().save(tk);
  return { tk, lead };
}

describe("composeCore", () => {
  test("画面が 1 つもつながっていなくても、エージェントが動く", async () => {
    const { lead } = await saveTask();
    const { core: c, cli } = await build();
    const screen = fakeClient();
    const conn = c.connect(screen.client);
    conn.start();
    await conn.close();
    await c.sessions.send(lead.id, "直して", []);
    expect(cli.starts()).toHaveLength(1);
    expect(screen.sent).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
  });

  test("あとからつないだ接続でも、同じタスクが見える", async () => {
    const { tk } = await saveTask();
    const { core: c } = await build();
    const first = await c.connect(fakeClient().client).handlers.tree(undefined);
    const second = await c.connect(fakeClient().client).handlers.tree(undefined);
    if (!first.ok) throw new Error("tree が失敗した");
    expect(first.value.flatMap((w) => w.tasks).map((t) => t.id)).toEqual([tk.id.toString()]);
    expect(second).toEqual(first);
  });

  test("確認が 1 件待っているところへ 2 つ目をつなぐと、2 つ目のバッジは 1、通知は 0 件", async () => {
    const { lead } = await saveTask();
    const { core: c } = await build();
    const [first, second] = [fakeClient(), fakeClient()];
    c.connect(first.client).start();
    const ask = (requestID: string): void =>
      c.publisher.publish({
        type: "AgentEventAppended",
        agent: lead.id,
        event: timelinetest.event({ kind: "permission_request", requestID, toolName: "Bash" }),
      });
    ask("r1");
    await first.log.waitFor(2, 1000);
    c.connect(second.client).start();
    await second.log.waitFor(1, 1000);
    expect(second.log.all()).toEqual([{ method: "SetCount", count: 1 }]);
    // 届いた順に扱うので、次の確認の通知が先に出れば、つなぐ前の分は通知していない
    ask("r2");
    await second.log.waitFor(3, 1000);
    const calls = second.log.all().map((x) => (x.method === "Notify" ? x.notice.request.requestID : x.method));
    expect(calls).toEqual(["SetCount", "SetCount", "r2"]);
  });

  test("要る道具が無ければ、環境変数を取り込んだあとに調べて警告に出す", async () => {
    const s = fakeSystem(dir, {
      missingTools: () => {
        s.calls.push("missingTools");
        return ["gh が見つかりません"];
      },
    });
    core = await composeCore(s.sys);
    expect(s.calls.indexOf("missingTools")).toBe(s.calls.indexOf("importEnv") + 1);
    const got = await core.connect(fakeClient().client).handlers.warnings(undefined);
    expect(got).toEqual({ ok: true, value: ["gh が見つかりません"] });
  });

  test("終えると、つながっている接続を全部閉じ、どの受け手も conflict で断る", async () => {
    const { core: c } = await build();
    const screens = [fakeClient(), fakeClient()];
    const conns = screens.map((s) => c.connect(s.client));
    for (const conn of conns) conn.start();
    await c.shutdown.run();
    c.publisher.publish({ type: "TaskChanged", task: task.newID() });
    expect(screens.map((s) => s.sent)).toEqual([[], []]);
    for (const conn of conns) {
      expect(await conn.handlers.tree(undefined)).toEqual({
        ok: false,
        error: { code: "conflict", message: "アプリを終了しています" },
      });
    }
  });
});

describe("Link", () => {
  // fakeLink は呼ばれた順を calls に残す。
  function fakeLink(name: string, calls: string[], fail = false): Link {
    const record = (what: string): void => {
      calls.push(`${name}:${what}`);
      if (fail) throw new Error(`${name} の失敗`);
    };
    return { start: () => record("start"), close: async () => record("close") };
  }

  test("start で並べた順に始め、終えるときに閉じる", async () => {
    const calls: string[] = [];
    const { core: c } = await build([fakeLink("a", calls), fakeLink("b", calls)]);
    expect(calls).toEqual([]);
    c.start();
    expect(calls).toEqual(["a:start", "b:start"]);
    await c.shutdown.run();
    expect(calls).toEqual(["a:start", "b:start", "a:close", "b:close"]);
  });

  test("1 つが投げても、残りを始めて閉じ、接続も閉じる", async () => {
    const calls: string[] = [];
    const syncFail: Link = {
      start: () => {},
      close: () => {
        throw new Error("同期の失敗");
      },
    };
    const { core: c } = await build([syncFail, fakeLink("a", calls, true), fakeLink("b", calls)]);
    const screen = fakeClient();
    c.connect(screen.client).start();
    c.start();
    await c.shutdown.run();
    c.publisher.publish({ type: "TaskChanged", task: task.newID() });
    expect(calls).toEqual(["a:start", "b:start", "a:close", "b:close"]);
    expect(screen.sent).toEqual([]);
    expect(logged.mock.calls).toEqual([
      ["外の相手とつなぐ部品を始められません", { err: "a の失敗" }],
      ["外の相手とつなぐ部品を閉じられません", { err: "同期の失敗" }],
      ["外の相手とつなぐ部品を閉じられません", { err: "a の失敗" }],
    ]);
  });
});

describe("unreadableWarnings", () => {
  const state = fspathtest.abs("/state/state.json");
  const kept = `記録と作業ファイルは残しています。記録: ${state.toString()}`;

  test("読めないものが無ければ何も出さない", () => {
    expect(unreadableWarnings([], [], [], state)).toEqual([]);
  });

  test("タスクは名前とワークスペースの表示名を並べ、分からないものはそう書く", () => {
    const home = workspace.open(
      workspace.newName("home"),
      fspathtest.abs("/w"),
      [],
      true,
      true,
      workspace.newTitle("自宅"),
    );
    const tasks = [
      { workspace: "home", name: "fix", title: "ログインの修正", dir: undefined, reason: "x" },
      { workspace: "beta", name: "fix-login", title: undefined, dir: undefined, reason: "x" },
      { workspace: undefined, name: undefined, title: undefined, dir: undefined, reason: "x" },
    ];
    expect(unreadableWarnings(tasks, [], [home], state)).toEqual([
      `保存データが壊れているため、次のタスクを表示していません: 『ログインの修正』（自宅）、『fix-login』（beta）、名前の分からないタスク。${kept}`,
    ]);
  });

  test("ワークスペースは別の文にする", () => {
    const ws = [
      { name: "alpha", title: undefined, reason: "x" },
      { name: undefined, title: undefined, reason: "x" },
    ];
    expect(unreadableWarnings([], ws, [], state)).toEqual([
      `保存データが壊れているため、次のワークスペースと中のタスクを表示していません: 『alpha』、名前の分からないワークスペース。${kept}`,
    ]);
  });
});

describe("migrateSolo", () => {
  test("移せなかったタスクは、そのタスクを名指しして警告に入れ、移せたタスクの引き継ぎは溜める", async () => {
    const t1 = soloTask().tk;
    const t2 = task.parseID("0193f3a0-0000-7000-8000-000000000009");
    const queued: task.Task[] = [];
    const warnings: string[] = [];
    await migrateSolo(
      warnings,
      { migrateSolo: async () => ({ migrated: [t1], failed: [{ id: t2, error: new Error("書けません") }] }) },
      { queueHandoff: async (t) => void queued.push(t) },
    );
    expect(queued).toEqual([t1]);
    expect(warnings).toEqual([
      "タスク 0193f3a0-0000-7000-8000-000000000009 をリード付きに移せませんでした。次の起動でもう一度試します: 書けません",
    ]);
  });

  test("タスクを読めなければ警告に入れ、起動は止めない", async () => {
    const warnings: string[] = [];
    await migrateSolo(
      warnings,
      {
        migrateSolo: async () => {
          throw new Error("読めません");
        },
      },
      { queueHandoff: async () => {} },
    );
    expect(warnings).toEqual(["ソロのタスクをリード付きに移せませんでした。次の起動でもう一度試します: 読めません"]);
  });

  test("引き継ぎを溜められなければ警告に入れ、残りのタスクも続ける", async () => {
    const t1 = soloTask().tk;
    const t2 = soloTask().tk;
    const queued: task.Task[] = [];
    const warnings: string[] = [];
    await migrateSolo(
      warnings,
      { migrateSolo: async () => ({ migrated: [t1, t2], failed: [] }) },
      {
        queueHandoff: async (t) => {
          if (t === t1) throw new Error("書けません");
          queued.push(t);
        },
      },
    );
    expect(queued).toEqual([t2]);
    expect(warnings).toEqual([
      `タスク『${t1.displayName()}』をリード付きに移しましたが、引き継ぎを溜められませんでした。リードの会話で、続きを指示してください: 書けません`,
    ]);
  });
});
