import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../../domain/errors";
import * as fspath from "../../../domain/fspath/fspath";
import * as sandbox from "../../../domain/sandbox/sandbox";
import { mergeEnv } from "../../proc/proc";
import { cleanup, tempDir } from "../helpers.test";
import { agentGitDirs, type ProfileOptions, profileArgs, readConfig } from "./profile";

afterEach(cleanup);

const onWindows = process.platform === "win32";

// describe の中身は、飛ばすときも読み込まれる
const abs = (p: string) => fspath.newAbs(onWindows ? `C:${p}` : p);
const reject = (why: string) =>
  `いまの状態ではできません: Codex のサンドボックスを用意できないため、起動できません。${why}`;

// プロファイルを使うのは macOS だけなので、POSIX のパスで確かめる
describe.skipIf(onWindows)("TestProfile", () => {
  const own = { gitDir: abs("/r/.git/worktrees/w"), commonDir: abs("/r/.git") };
  const secrets = [abs("/app/remote")];
  const agentScope = sandbox.forAgent({
    worktree: abs("/t/w"),
    own,
    repoDir: abs("/r"),
    copies: abs("/app/roots"),
    copyGitDir: abs("/r/.git/worktrees/copy"),
    secrets,
  });
  const options = (over: Partial<ProfileOptions> = {}): ProfileOptions => ({
    scope: { ...agentScope, allowWrite: sandbox.writable(own) },
    worktrees: [abs("/t/w")],
    cwd: abs("/t/w"),
    hidden: abs("/app/cx"),
    env: { home: "/h", env: { npm_config_cache: "relative" }, sockets: ["/s/agent.sock"] },
    ...over,
  });

  type Profile = {
    extends: string;
    filesystem: Record<string, unknown>;
    network: { enabled: boolean; domains: Record<string, string>; unix_sockets: Record<string, string> };
  };
  const build = async (config: Record<string, unknown>, o = options()): Promise<Profile> => {
    const args = await profileArgs(o, config);
    expect(args[0]).toBe("-c");
    expect(args[3]).toBe('default_permissions="tsumugi"');
    expect(args.slice(6)).toEqual(["--enable", "network_proxy"]);
    // サンドボックスの外での実行を、利用者の確認に回さない
    expect(Bun.TOML.parse(args[5] ?? "")).toMatchObject({
      approval_policy: { granular: { sandbox_approval: false, rules: false, request_permissions: false } },
    });
    return (Bun.TOML.parse(args[1] ?? "") as { permissions: { tsumugi: Profile } }).permissions.tsumugi;
  };

  test("エージェントは worktree と git の置き場だけを書け、鍵は読めない", async () => {
    const p = await build({});
    expect(p.extends).toBe(":workspace");
    expect(p.filesystem).toMatchObject({
      "/t/w": "write",
      "/r/.git/objects": "write",
      "/r/.git/refs": "write",
      "/r/.git/worktrees/w": "write",
      "/h/.bun/install/cache": "write",
      "/r/.git/hooks": "read",
      "/r/.git/config": "read",
      "/r/.git/worktrees/w/gitdir": "read",
      "/t/w/.git": "read",
      "/t/w/.codex": "read",
      "/t/w/.agents": "read",
      "/app/remote": "deny",
      "/app/cx": "deny",
    });
    expect(p.filesystem).not.toHaveProperty("relative");
    expect(p.filesystem).not.toHaveProperty(":workspace_roots");
  });

  test("通信は許可した先と SSH のエージェントだけ", async () => {
    const { network } = await build({});
    expect(network).toMatchObject({
      enabled: true,
      allow_local_binding: false,
      dangerously_allow_all_unix_sockets: false,
      unix_sockets: { "/s/agent.sock": "allow" },
    });
    expect(network.domains["github.com"]).toBe("allow");
  });

  test("リードはタスクのフォルダの直下に書けず、自分の worktree に書ける", async () => {
    const o = options({ cwd: abs("/t"), worktrees: [abs("/t/a"), abs("/t/b")] });
    const p = await build({}, o);
    expect(p.filesystem).toMatchObject({
      ":workspace_roots": { ".": "read" },
      "/t/a": "write",
      "/t/b": "write",
      "/t/.codex": "read",
      "/t/b/.agents": "read",
    });
  });

  test("利用者のプロファイルを土台にし、親までたどった禁止を弱めない", async () => {
    const config = {
      default_permissions: "dev",
      permissions: {
        base: {
          extends: ":read-only",
          filesystem: { "/r/.git/refs": "deny", "/t/w": { ".": "read", secret: "deny", sub: "write" } },
          network: { domains: { "GitHub.com": "deny" }, unix_sockets: { "/s/agent.sock": "deny" } },
        },
        dev: { description: null, extends: "base", filesystem: { glob_scan_max_depth: null, "/r/.git/hooks": "deny" } },
      },
    };
    const p = await build(config);
    expect(p.extends).toBe("dev");
    expect(p.filesystem).toMatchObject({
      "/r/.git/refs": "deny",
      "/r/.git/hooks": "deny",
      "/t/w": { ".": "write" },
    });
    expect(Object.keys(p.network.domains)).not.toContain("github.com");
    expect(Object.keys(p.network.domains)).toContain("api.github.com");
    expect(p.network.unix_sockets).toEqual({});
  });

  test("塞ぐ所の中を利用者が開けていても読むだけにする", async () => {
    const p = await build({
      default_permissions: "dev",
      permissions: { dev: { filesystem: { "/r/.git/hooks": { ".": "write", x: "write" } } } },
    });
    expect(p.filesystem["/r/.git/hooks"]).toEqual({ ".": "read", x: "read" });
  });

  test("組み込みの土台は :workspace にそろえる", async () => {
    expect((await build({ default_permissions: ":danger-full-access" })).extends).toBe(":workspace");
  });

  const broken: [name: string, config: Record<string, unknown>, why: string][] = [
    [
      "名前がぶつかる",
      { permissions: { tsumugi: {} } },
      "Codex の設定に、tsumugi が使う名前(tsumugi)のプロファイルがあります。別の名前に変えてください",
    ],
    ["名前が文字列でない", { default_permissions: 1 }, "Codex の設定の default_permissions を読めません"],
    ["土台が無い", { default_permissions: "dev" }, 'Codex の設定のプロファイル "dev" を読めません'],
    [
      "土台が輪になる",
      { default_permissions: "a", permissions: { a: { extends: "b" }, b: { extends: "a" } } },
      'Codex の設定のプロファイル "a" を読めません',
    ],
    ...(
      [
        ["鍵の置き場所を開ける", { filesystem: { "/app/remote/key": "read" } }, "/app/remote/key"],
        ["表の中で鍵の置き場所を開ける", { filesystem: { "/app": { "remote/key": "read" } } }, "/app/remote/key"],
        ["記号の手前が鍵の置き場所", { filesystem: { "/app/REMOTE/*": "read" } }, "/app/REMOTE/*"],
        ["作業場所に鍵の置き場所を足す", { workspace_roots: { "/app/remote": true } }, "/app/remote"],
      ] as const
    ).map(([name, dev, at]): [string, Record<string, unknown>, string] => [
      name,
      { default_permissions: "dev", permissions: { dev } },
      `Codex の設定のプロファイルが、リモート接続の鍵の置き場所を開けています("${at}")。外してください`,
    ]),
  ];
  test.each(broken)("%s なら投げる", async (_, config, why) => {
    const e = await profileArgs(options(), config).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toBe(reject(why));
  });

  test("リンク越しに鍵の置き場所を開けていても投げる", async () => {
    const dir = tempDir();
    symlinkSync(path.join(dir, "remote"), path.join(dir, "link"));
    const o = options({ scope: { ...agentScope, denyRead: [abs(path.join(dir, "remote"))] } });
    const config = {
      default_permissions: "dev",
      permissions: { dev: { filesystem: { [path.join(dir, "link", "key")]: "read" } } },
    };
    await expect(profileArgs(o, config)).rejects.toBeInstanceOf(ConflictError);
  });

  test("git の置き場を範囲から求める", () => {
    expect(agentGitDirs(agentScope)).toEqual(own);
    expect(() => agentGitDirs({ ...agentScope, denyWrite: [] })).toThrow(
      "エージェントの git の置き場が範囲から分かりません",
    );
  });

  // 標準入力の行に reply で答える偽の codex。
  const fakeCodex = (reply: string): [string, string] => {
    const dir = tempDir();
    const bin = path.join(dir, "codex");
    writeFileSync(
      bin,
      `#!${process.execPath}
if (process.argv[2] !== "app-server") process.exit(1);
require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  const send = (x) => console.log(JSON.stringify(x));
  ${reply}
});
`,
    );
    chmodSync(bin, 0o755);
    return [bin, dir];
  };

  test("config/read の設定を返す", async () => {
    const [bin, dir] = fakeCodex(`
      console.log("ログ");
      if (m.method === "initialize") send({ id: m.id, result: {} });
      if (m.method === "config/read") send({ id: m.id, result: { config: { default_permissions: "dev" } } });`);
    expect(await readConfig(bin, dir, mergeEnv({}))).toEqual({ default_permissions: "dev" });
  });

  test.each([
    ["断られた", `send({ id: m.id, error: { message: "x" } });`],
    ["返事をせずに終わった", "process.exit(0);"],
  ])("%s なら投げる", async (_, reply) => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const [bin, dir] = fakeCodex(reply);
      const e = await readConfig(bin, dir, mergeEnv({})).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as Error).message).toBe(
        reject("Codex の設定を読めません。ターミナルで codex が起動するかを確かめてください"),
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("取り消しは理由のまま投げる", async () => {
    const [bin, dir] = fakeCodex("");
    const ac = new AbortController();
    const reason = new Error("取り消し");
    setTimeout(() => ac.abort(reason), 50);
    await expect(readConfig(bin, dir, mergeEnv({}), ac.signal)).rejects.toBe(reason);
  });
});
