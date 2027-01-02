import { afterEach, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../../domain/errors";
import { mergeEnv, run } from "../../proc/proc";
import { removeTemps, startOpts, tempDir } from "../claude/testutil.test";
import { CodexAdapter } from "./adapter";
import { FakeCodex, type FakeServer, Refusal } from "./fake.test";
import { obj, str } from "./json";

afterEach(removeTemps);

const adapter = (codex: FakeCodex) => new CodexAdapter(codex.openGuard, process.execPath, codex.spawn);
const failure = (p: Promise<unknown>) => p.then(() => undefined).catch((e: unknown) => e as Error);

describe("start", () => {
  test("フックを聞いてから、信頼済みにして起こし直し、守りの名前と道具を付けて会話を始める", async () => {
    const codex = new FakeCodex();
    const tool = { name: "ws_ls", description: "一覧", input: {}, handle: () => Promise.reject(new Error("x")) };
    const p = await adapter(codex).start({ ...startOpts(), tools: [tool] });
    expect(codex.servers).toHaveLength(2);
    expect(codex.servers[0]?.exitCode).toBe(0);
    expect(codex.servers[0]?.args.slice(-1)).toEqual(["guard"]);
    expect(codex.servers[1]?.args.slice(-2)).toEqual(["guard", "trust"]);
    const start = await codex.got("thread/start");
    expect(start).toMatchObject({ permissions: "tsumugi", developerInstructions: "あなたはエージェント" });
    expect(start).not.toHaveProperty("model");
    expect(start).not.toHaveProperty("approvalPolicy");
    expect(start["dynamicTools"]).toHaveLength(1);
    await p.stop(1000);
    expect(codex.guards.map((g) => g.closed)).toEqual([true]);
  });

  test("作業場所とリポの本体を、信頼しないものとして渡す", async () => {
    const codex = new FakeCodex();
    const repo = path.join(tempDir(), "repo");
    const wt = path.join(tempDir(), "wt");
    const git = async (...args: string[]) => {
      const id = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"];
      const r = await run("git", [...id, ...args], { env: mergeEnv({}) });
      if (r.code !== 0) throw new Error(r.stderr);
    };
    await git("init", "-q", repo);
    await git("-C", repo, "commit", "-q", "--allow-empty", "-m", "x");
    await git("-C", repo, "worktree", "add", "-q", "--detach", wt);
    const p = await adapter(codex).start(startOpts(wt));
    const arg = str(codex.last.args[2]);
    expect(codex.last.args.slice(0, 2)).toEqual(["app-server", "-c"]);
    expect(arg).toStartWith("projects={");
    for (const dir of [wt, realpathSync.native(wt), realpathSync.native(repo)])
      expect(arg).toContain(`${JSON.stringify(dir)}={trust_level="untrusted"}`);
    await p.stop(1000);
  });

  for (const [name, row] of [
    ["信頼済みにならない", { source: "sessionFlags", trustStatus: "untrusted", enabled: true }],
    ["切ってある", { source: "sessionFlags", trustStatus: "trusted", enabled: false }],
    ["一覧に無い", { source: "user", trustStatus: "trusted", enabled: true }],
  ] as const) {
    test(`自分のフックが${name}なら、片づけて起動を失敗にする`, async () => {
      const codex = new FakeCodex();
      codex.on("hooks/list", () => ({ data: [{ hooks: [row] }] }));
      const err = await failure(adapter(codex).start(startOpts()));
      expect(err).toBeInstanceOf(ConflictError);
      expect(err?.message).toBe(
        "いまの状態ではできません: Codex のフックを有効にできないため、エージェントを起動できません",
      );
      expect(codex.servers.every((s) => s.exitCode !== null)).toBe(true);
      expect(codex.guards.map((g) => g.closed)).toEqual([true]);
      expect(codex.params("thread/start")).toEqual([]);
    });
  }

  test("守りには、自分のものに限らずフックの全部を、有効かどうかも添えて渡す", async () => {
    const codex = new FakeCodex();
    const own = { key: "a", source: "sessionFlags", currentHash: "h", trustStatus: "trusted", enabled: true };
    const other = { key: "b", source: "user", currentHash: "i", trustStatus: "trusted", enabled: false };
    codex.on("hooks/list", () => ({ data: [{ hooks: [own, other] }] }));
    let got: unknown;
    const a = new CodexAdapter(
      async (opts) => ({
        ...(await codex.openGuard(opts)),
        trustArgs: (hooks) => {
          got = hooks;
          return [];
        },
      }),
      process.execPath,
      codex.spawn,
    );
    await (await a.start(startOpts())).stop(1000);
    expect(got).toEqual([own, other]);
  });

  // codex の出す文には、利用者の config.toml の行がそのまま入ることがある
  const secret = `config.toml:3:1: だめ\n3 | experimental_bearer_token = "sk-secret"`;
  const hint = "ターミナルで codex が起動するかを確かめてください。詳しい理由はログにあります";
  for (const [name, method, act, reason] of [
    ["会話を断られた", "thread/start", () => ({}), "codex に要求を断られました"],
    ["途中で終わった", "thread/start", (s: FakeServer) => s.exit(3), "codex が終了しました（コード 3）"],
    ["起こしてすぐ終わった", "initialize", (s: FakeServer) => s.exit(1), "codex が終了しました（コード 1）"],
  ] as const) {
    test(`${name}なら、片づけて、codex の出した文を含まない理由で断る`, async () => {
      const codex = new FakeCodex();
      codex.on(method, (_, s) => {
        s.stderr.write(secret);
        act(s);
        throw new Refusal(secret);
      });
      const err = await failure(adapter(codex).start(startOpts()));
      expect(err).toBeInstanceOf(ConflictError);
      expect(err?.message).toBe(`いまの状態ではできません: Codex を起動できません: ${reason}。${hint}`);
      expect(codex.last.exitCode).not.toBeNull();
      expect(codex.guards.map((g) => g.closed)).toEqual([true]);
    });
  }

  test("codex のほかの失敗は、理由を出さずに断る", async () => {
    const spawn = () => {
      throw new Error("TOKEN=sk-secret");
    };
    const a = new CodexAdapter(new FakeCodex().openGuard, process.execPath, spawn);
    const err = await failure(a.start(startOpts()));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err?.message).toBe(`いまの状態ではできません: Codex を起動できません。${hint}`);
  });

  test("途中で取り消されたら、片づけて signal.reason を投げる", async () => {
    const codex = new FakeCodex();
    const ac = new AbortController();
    codex.on("thread/start", () => {
      ac.abort();
      return {};
    });
    const err: unknown = await failure(adapter(codex).start(startOpts(), ac.signal));
    expect(err).toBe(ac.signal.reason);
    expect(codex.servers.every((s) => s.exitCode !== null)).toBe(true);
    expect(codex.guards.map((g) => g.closed)).toEqual([true]);
  });
});

describe("ログインしていないとき", () => {
  const loggedOut = (requiresOpenaiAuth: boolean) => {
    const codex = new FakeCodex();
    codex.on("account/read", () => ({ account: null, requiresOpenaiAuth }));
    return codex;
  };
  const message = "いまの状態ではできません: Codex にログインしていません。ターミナルで codex login を実行してください";

  test("一覧も会話も、ログインのしかたを伝えて断り、片づける", async () => {
    for (const act of ["catalog", "start"] as const) {
      const codex = loggedOut(true);
      const err = await failure(adapter(codex)[act](startOpts()));
      expect(err).toBeInstanceOf(ConflictError);
      expect(err?.message).toBe(message);
      expect(codex.servers.every((s) => s.exitCode !== null)).toBe(true);
      expect(codex.guards.every((g) => g.closed)).toBe(true);
    }
  });

  test("ログインの要らない接続先を使う人は断らない", async () => {
    expect(await adapter(loggedOut(false)).catalog(startOpts())).toBeDefined();
  });
});

describe("prepare", () => {
  test("codex が無ければ断る", async () => {
    const a = new CodexAdapter(new FakeCodex().openGuard, "tsumugi-no-such-codex");
    expect(await failure(a.prepare(startOpts()))).toBeInstanceOf(ConflictError);
  });
});

describe("catalog", () => {
  test("守りも会話も無しで、スキルとモデルを取って止める", async () => {
    const codex = new FakeCodex();
    const got = await adapter(codex).catalog(startOpts());
    expect(got?.commands.map((c) => c.name)).toEqual(["agent-rules", "compact"]);
    expect(got?.models.map((m) => m.id.toString())).toEqual(["gpt-6.2-sol"]);
    expect(codex.guards).toEqual([]);
    expect(codex.params("thread/start")).toEqual([]);
    expect(codex.last.exitCode).toBe(0);
    const roots = obj(await codex.got("skills/extraRoots/set"))["extraRoots"];
    expect(roots).toEqual([expect.stringMatching(/[\\/]skills$/)]);
  });

  test("答えが無ければ undefined", async () => {
    const codex = new FakeCodex();
    codex.on("model/list", (_, s) => {
      s.exit(1);
      return {};
    });
    expect(await adapter(codex).catalog(startOpts())).toBeUndefined();
  });

  test("起動できなければ、codex の出した文を含まない理由で断る", async () => {
    const codex = new FakeCodex();
    codex.on("initialize", () => {
      throw new Refusal(`config.toml が壊れています: token = "sk-secret"`);
    });
    const err = await failure(adapter(codex).catalog(startOpts()));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err?.message).toBe(
      "いまの状態ではできません: Codex を起動できません: codex に要求を断られました。ターミナルで codex が起動するかを確かめてください。詳しい理由はログにあります",
    );
  });

  test("返事が無いまま取り消されたら、どの段でも、止めて signal.reason を投げる", async () => {
    for (const method of ["initialize", "skills/extraRoots/set", "account/read", "model/list"]) {
      const codex = new FakeCodex();
      const ac = new AbortController();
      codex.on(method, (_, s) => {
        // 返事を書かせない
        s.write = () => {};
        ac.abort();
        return {};
      });
      const err: unknown = await failure(adapter(codex).catalog(startOpts(), ac.signal));
      expect(err).toBe(ac.signal.reason);
      expect(codex.last.exitCode).not.toBeNull();
    }
  });
});

describe("planUsage", () => {
  const limits = { rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: null } } };

  test("守りも会話も無しで使用率を取って止める", async () => {
    const codex = new FakeCodex();
    codex.on("account/rateLimits/read", () => limits);
    expect(await adapter(codex).planUsage(startOpts())).toMatchObject({ windows: [{ minutes: 300, percent: 40 }] });
    expect(codex.guards).toEqual([]);
    expect(codex.params("thread/start")).toEqual([]);
    expect(codex.last.exitCode).toBe(0);
  });

  test("codex が無ければ、投げずに undefined", async () => {
    const a = new CodexAdapter(new FakeCodex().openGuard, "tsumugi-no-such-codex");
    expect(await a.planUsage(startOpts())).toBeUndefined();
  });

  test("取り消されたら、止めてから signal.reason を投げる", async () => {
    const codex = new FakeCodex();
    const ac = new AbortController();
    codex.on("account/rateLimits/read", () => {
      ac.abort();
      return limits;
    });
    const err: unknown = await failure(adapter(codex).planUsage(startOpts(), ac.signal));
    expect(err).toBe(ac.signal.reason);
    expect(codex.last.exitCode).not.toBeNull();
  });
});
