import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as remotetest from "../app/remote/remotetest/fake";
import type { Adapter } from "../app/session/cli";
import * as sessiontest from "../app/session/sessiontest/fake";
import type * as agent from "../domain/agent/agent";
import { ConflictError } from "../domain/errors";
import * as fspath from "../domain/fspath/fspath";
import * as remote from "../domain/remote/remote";
import * as task from "../domain/task/task";
import * as workspace from "../domain/workspace/workspace";
import * as fspathtest from "../fspathtest/fspathtest";
import * as filestore from "../infra/filestore/filestore";
import * as gittest from "../infra/git/helpers.test";
import { createIdentity, fingerprint } from "../infra/remotelink/certificate";
import { type Composed, compose, type Host, migrateSolo, type System, unreadableWarnings } from "./compose";
import { leadTask, soloTask } from "./helpers.test";
import type { NotificationClick, NotificationOptions } from "./notifier";
import type { Messages } from "./publisher";

// Electrobun に触れるもの(Host)と、
// 利用者の環境に触れるもの(System: ログ、ログインシェル、状態の置き場所、ghq、claude)を差し替えて組み立てる。
// 状態の置き場所は一時ディレクトリにし、本物の claude は起動しない。

gittest.setup();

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

// withRepo はエージェントの本体を、一時ディレクトリの本物のリポにする(起動の前に、本体から設定の写しを作るため)。
async function withRepo(tk: task.Task, a: agent.Agent): Promise<{ tk: task.Task; a: agent.Agent }> {
  const { clone } = await gittest.newOriginAndClone(path.join(dir, "repos"));
  const moved = a.with({ repoDir: clone });
  return { tk: tk.with({ agents: tk.agents.map((x) => (x.id.equals(a.id) ? moved : x)) }), a: moved };
}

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
    writeClipboard: () => {},
    pickSaveFolder: async () => [],
  };
  return { host, shown, sent, badges, clicks, fronted: () => fronted };
}

// 呼ばれたら calls に残して投げる Transport。
function unusedTransport(calls: string[]): System["transport"] {
  const transport = new remotetest.FakeTransport(new remotetest.FakeNetwork(), "unused");
  const used = (name: string) => () => {
    calls.push(name);
    throw new Error(`使わないはずの ${name} が呼ばれました`);
  };
  transport.createIdentity = used("createIdentity");
  transport.listen = used("listen");
  transport.dial = used("dial");
  return transport;
}

const keysDir = () => path.join(dir, "local", "keys");
// もう片方のアプリの鍵の置き場所の代わり。親ごと無い。
const otherKeysDir = () => path.join(dir, "local-dev", "keys");

// System の差し替え。cli は Claude のアダプター。
type Over = Partial<System> & { readonly cli?: sessiontest.Adapter };

// fakeSystem は一時ディレクトリを置き場所にし、claude をフェイクにした System。calls に呼ばれた順を残す。
function fakeSystem({ cli = new sessiontest.Adapter(new sessiontest.Watch()), ...over }: Over = {}) {
  const calls: string[] = [];
  const codex = new sessiontest.Adapter(new sessiontest.Watch(), "openai");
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
    // 状態の置き場所とは別の親を渡す(Windows の形)
    remoteDir: () => {
      calls.push("remoteDir");
      return { dir: fspath.newAbs(keysDir()), others: [fspath.newAbs(otherKeysDir())], unavailable: undefined };
    },
    ghqRoot: async () => {
      calls.push("ghqRoot");
      throw new Error("ghq: not found");
    },
    clis: () => ({ claude: cli, openai: codex }),
    codexUnavailable: undefined,
    // リモート接続はオフなので、待ち受けも接続もしない。呼ばれたら calls に残る
    transport: unusedTransport(calls),
    checkVersion: async () => {
      calls.push("checkVersion");
      return { warning: "" };
    },
    ...over,
  };
  return { sys, calls, cli, codex };
}

async function build(over: Over = {}) {
  const h = fakeHost();
  const s = fakeSystem(over);
  composed = await compose(h.host, s.sys);
  return { ...h, ...s, c: composed };
}

describe("compose", () => {
  test("決まった順に始め、同梱のプラグインを状態の置き場所に置く", async () => {
    const h = fakeHost();
    const s = fakeSystem();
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
      "remoteDir",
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

  test("Claude がオフなら、版の確かめも一覧の取り直しもせず、警告を出さない", async () => {
    const ai = { claude: { enabled: false }, openai: { enabled: true } };
    writeFileSync(path.join(dir, "state.json"), JSON.stringify({ version: 2, settings: { ai } }), { mode: 0o600 });
    const s = fakeSystem();
    const probe = spyOn(s.cli, "catalog");
    composed = await compose(fakeHost().host, s.sys);
    expect(await composed.handlers.warnings(undefined)).toEqual({ ok: true, value: [] });
    await composed.refreshed;
    expect(s.calls).not.toContain("checkVersion");
    expect(probe).not.toHaveBeenCalled();
  });

  const withAI = (claude: boolean, openai: boolean) =>
    writeFileSync(
      path.join(dir, "state.json"),
      JSON.stringify({ version: 2, settings: { ai: { claude: { enabled: claude }, openai: { enabled: openai } } } }),
      { mode: 0o600 },
    );

  test("Codex がオフなら、確かめず、何も置かない", async () => {
    const h = fakeHost();
    const s = fakeSystem();
    const prepare = spyOn(s.codex, "prepare");
    composed = await compose(h.host, s.sys);
    await composed.refreshed;
    expect(prepare).not.toHaveBeenCalled();
    expect(readdirSync(dir).filter((n) => /codex|cx/.test(n))).toEqual([]);
  });

  test("Codex がオンなら、スキルを置いてから一覧を取る", async () => {
    withAI(true, true);
    const s = fakeSystem();
    const skill = path.join(dir, "codex-plugin", "skills", "lead", "SKILL.md");
    const placed: boolean[] = [];
    spyOn(s.codex, "catalog").mockImplementation(async () => {
      placed.push(existsSync(skill));
      return undefined;
    });
    composed = await compose(fakeHost().host, s.sys);
    await composed.refreshed;
    expect(placed).toEqual([true]);
    expect(await composed.handlers.warnings(undefined)).toEqual({ ok: true, value: [] });
  });

  test("オンの Codex が使えなければ警告に出し、ほかの設定の保存は止めない", async () => {
    withAI(true, true);
    const s = fakeSystem();
    s.codex.failPrepare(new ConflictError("Codex にログインしていません"));
    composed = await compose(fakeHost().host, s.sys);
    const { handlers } = composed;
    await composed.refreshed;
    expect(await handlers.warnings(undefined)).toEqual({
      ok: true,
      value: ["いまの状態ではできません: Codex にログインしていません"],
    });
    const got = await handlers.settings(undefined);
    if (!got.ok) throw new Error("settings が失敗した");
    expect(await handlers.saveAISettings({ input: { ...got.value.ai, threshold: 50 } })).toEqual({
      ok: true,
      value: undefined,
    });
  });

  test("Claude の警告は Codex の確かめを待たずに返し、Codex の分は分かったときに足す", async () => {
    withAI(true, true);
    const s = fakeSystem({ checkVersion: async () => ({ warning: "claude の警告" }) });
    const { promise, reject } = Promise.withResolvers<never>();
    spyOn(s.codex, "catalog").mockImplementation(() => promise);
    composed = await compose(fakeHost().host, s.sys);
    const { handlers, refreshed } = composed;
    expect(await handlers.warnings(undefined)).toEqual({ ok: true, value: ["claude の警告"] });
    reject(new ConflictError("Codex にログインしていません"));
    await refreshed;
    expect(await handlers.warnings(undefined)).toEqual({
      ok: true,
      value: ["claude の警告", "いまの状態ではできません: Codex にログインしていません"],
    });
  });

  test("Codex を使えない理由を、設定に出す", async () => {
    const { c } = await build({ codexUnavailable: "Windows ではまだ使えません" });
    expect(await c.handlers.settings(undefined)).toMatchObject({
      ok: true,
      value: { codexUnavailable: "Windows ではまだ使えません" },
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
    const s = fakeSystem();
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

  test("状態の置き場所が分からなければ投げる", async () => {
    const h = fakeHost();
    const s = fakeSystem({
      appSupportDir: () => {
        throw new Error("ホームディレクトリが分かりません: $HOME is not defined");
      },
    });
    await expect(compose(h.host, s.sys)).rejects.toThrow("ホームディレクトリが分かりません");
  });

  test("鍵の置き場所が分からなければ投げる", async () => {
    const h = fakeHost();
    const s = fakeSystem({
      remoteDir: () => {
        throw new Error("ホームディレクトリが分かりません: $HOME is not defined");
      },
    });
    await expect(compose(h.host, s.sys)).rejects.toThrow("ホームディレクトリが分かりません");
  });

  test.skipIf(!gittest.hasGit)(
    "エージェントの起動の指定に、System の鍵の置き場所と、先に用意した設定の写しが渡る",
    async () => {
      const lead = leadTask();
      const { tk, a } = await withRepo(lead.tk, lead.a);
      const { store } = filestore.open(fspath.newAbs(dir));
      // git の置き場を引かないよう、サンドボックスはオフにする
      const ws = workspace.open(tk.workspace, fspath.newAbs(path.join(dir, "ws")), [], false, false);
      await store.workspaces().save(ws);
      await store.tasks().save(tk);
      const watch = new sessiontest.Watch();
      const cli = new sessiontest.Adapter(watch);
      const { c } = await build({ cli });
      // 起動を呼んだ時点で、渡す設定の写しができているか
      const copy = path.join(dir, "config-roots", a.id.toString());
      const ready: boolean[] = [];
      const start = cli.start.bind(cli);
      spyOn(cli, "start").mockImplementation(async (o) => {
        if (o.configRoot !== undefined) ready.push(existsSync(path.join(o.configRoot.toString(), ".git")));
        return start(o);
      });

      expect(await c.handlers.send({ agentId: a.id.toString(), text: "直して", attachments: [] })).toEqual({
        ok: true,
        value: undefined,
      });
      // 同じ送信で、リードも起きる
      const mine = () => cli.starts().find((o) => o.cwd.equals(a.worktree));
      await watch.until("エージェントの起動", () => mine() !== undefined);
      const opts = mine();
      expect(opts?.configRoot?.toString()).toBe(copy);
      expect(ready).toEqual([true]);
      expect(opts?.hidden.map(String)).toEqual([keysDir(), otherKeysDir()]);
      expect(opts?.guard?.kind === "agent" ? opts.guard.secrets.map(String) : []).toEqual([keysDir(), otherKeysDir()]);
    },
    gittest.timeout,
  );

  test.skipIf(!gittest.hasGit)(
    "鍵の置き場所が使えなくても起動し、ガードは掛けたまま、リモート接続だけを理由を出して断る",
    async () => {
      // 前にオンにした人
      writeFileSync(path.join(dir, "remote.json"), JSON.stringify({ enabled: true }));
      const unavailable = "置き場所が分かりません";
      const lead = leadTask();
      const { tk, a } = await withRepo(lead.tk, lead.a);
      const { store } = filestore.open(fspath.newAbs(dir));
      const ws = workspace.open(tk.workspace, fspath.newAbs(path.join(dir, "ws")), [], false, false);
      await store.workspaces().save(ws);
      await store.tasks().save(tk);
      const watch = new sessiontest.Watch();
      const cli = new sessiontest.Adapter(watch);
      const { c, calls } = await build({
        cli,
        remoteDir: () => ({ dir: fspath.newAbs(keysDir()), others: [fspath.newAbs(otherKeysDir())], unavailable }),
      });

      const refused = {
        ok: false,
        error: { code: "conflict", message: `いまの状態ではできません: ${unavailable}` },
      } as const;
      const code = remote.formatCode({ fingerprint: remote.newFingerprint("ab".repeat(32)), secret: "A".repeat(22) });
      expect(await c.handlers.remoteStatus(undefined)).toMatchObject({
        ok: true,
        value: { peers: [], blocked: unavailable },
      });
      expect(await c.handlers.issueRemoteCode(undefined)).toEqual(refused);
      expect(await c.handlers.connectRemote({ address: "192.0.2.1", code })).toEqual(refused);

      expect(await c.handlers.send({ agentId: a.id.toString(), text: "直して", attachments: [] })).toEqual({
        ok: true,
        value: undefined,
      });
      const mine = () => cli.starts().find((o) => o.cwd.equals(a.worktree));
      await watch.until("エージェントの起動", () => mine() !== undefined);
      const opts = mine();
      expect(opts?.hidden.map(String)).toEqual([keysDir(), otherKeysDir()]);
      expect(opts?.guard?.kind === "agent" ? opts.guard.secrets.map(String) : []).toEqual([keysDir(), otherKeysDir()]);

      expect(await c.handlers.setRemote({ on: false })).toEqual({ ok: true, value: undefined });
      expect(await c.handlers.remoteStatus(undefined)).toMatchObject({ ok: true, value: { code: "", peers: [] } });
      // 待ち受けも接続も鍵の用意もせず(呼べば calls に残る)、フォルダもできない
      expect(calls.filter((n) => ["createIdentity", "listen", "dial"].includes(n))).toEqual([]);
      expect(existsSync(keysDir())).toBe(false);
      expect(existsSync(path.dirname(otherKeysDir()))).toBe(false);
    },
    gittest.timeout,
  );

  test("リモート接続をオンにして自分の鍵の置き場所を使っても、ほかの置き場所は作らない", async () => {
    // 鍵の部品は保存の前に鍵と証明書の組を確かめるので、偽の通信でも本物の鍵を作る
    const transport = new remotetest.FakeTransport(new remotetest.FakeNetwork(), "192.0.2.1");
    transport.createIdentity = createIdentity;
    transport.fingerprint = fingerprint;
    const { c } = await build({ transport });

    expect(await c.handlers.setRemote({ on: true })).toEqual({ ok: true, value: undefined });
    expect(await c.handlers.issueRemoteCode(undefined)).toMatchObject({ ok: true });

    expect(readdirSync(keysDir())).not.toEqual([]);
    expect(existsSync(path.dirname(otherKeysDir()))).toBe(false);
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
