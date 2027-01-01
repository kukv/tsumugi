// codex app-server を、守り(権限プロファイルとフック)を掛けて起こす。
import { realpathSync } from "node:fs";
import path from "node:path";
import type { StartOptions } from "../../../app/session/cli";
import { ConflictError, errorText } from "../../../domain/errors";
import { trimSpace } from "../../../domain/strings";
import { type GroupOptions, mergeEnv, run, withTimeout } from "../../proc/proc";
import { arr, obj, str } from "./json";
import { AppServer, type Spawned } from "./server";

// 守りを掛けた app-server が読み込んだフック(hooks/list の 1 行)。
export type HookInfo = {
  readonly key: string;
  readonly source: string;
  readonly currentHash: string;
  readonly trustStatus: string;
  readonly enabled: boolean;
};

// 1 回の起動に掛ける守り。
export type LaunchGuard = {
  // app-server に足す引数。
  readonly args: readonly string[];
  // 会話に付ける権限プロファイルの名前。undefined なら付けない。
  readonly profile: string | undefined;
  // hooks/list の結果の全部から、フックを信頼済みにする引数を作る。自分のフックが無ければ投げる。
  trustArgs(hooks: readonly HookInfo[]): readonly string[];
  close(): Promise<void>;
};

export type OpenGuard = (opts: StartOptions, signal?: AbortSignal) => Promise<LaunchGuard>;

export type Spawner = (cmd: string, args: readonly string[], opts: GroupOptions) => Spawned;

// 起こした app-server。closed は、終わって守りも片づけたら解決する。投げない。
export type Launched = {
  readonly server: AppServer;
  readonly profile: string | undefined;
  readonly closed: Promise<void>;
};

// 何も頼んでいない app-server が、stdin を閉じてから自分で終わるのを待つ上限。過ぎたら止める。
export const idleStopMs = 2000;

const gitTimeout = 10_000;
// -c で渡したフックの source。
const ownSource = "sessionFlags";

// launch は守りを開き、フックを信頼済みにした app-server を起こす。フックを信頼済みにできなければ起動しない。
// フックのハッシュは app-server に聞かないと分からないので、1 度起こして聞き、止めてから起こし直す。
// onSpawn には起こしたものを渡す(起動の途中でも止められるように)。途中で失敗したら、全部片づけてから投げる。
// 呼び出し元の取り消しは signal.reason で投げる。
export async function launch(
  exe: string,
  spawn: Spawner,
  openGuard: OpenGuard,
  opts: StartOptions,
  onSpawn: (s: AppServer) => void,
  signal?: AbortSignal,
): Promise<Launched> {
  signal?.throwIfAborted();
  const projects = await untrusted(opts.cwd.toString(), signal);
  const guard = await openGuard(opts, signal);
  const open = (args: readonly string[]) => openServer(exe, spawn, [...projects, ...args], opts, onSpawn, signal);
  let server: AppServer | undefined;
  try {
    server = await open(guard.args);
    const trust = guard.trustArgs(await listHooks(server, opts));
    await server.stop(idleStopMs);
    server = await open([...guard.args, ...trust]);
    const own = (await listHooks(server, opts)).filter((h) => h.source === ownSource);
    if (own.length === 0 || own.some((h) => h.trustStatus !== "trusted" || !h.enabled)) {
      throw new ConflictError("Codex のフックを有効にできないため、エージェントを起動できません");
    }
    await addSkills(server, opts);
    signal?.throwIfAborted();
  } catch (e) {
    await server?.stop(0);
    await closeGuard(guard);
    signal?.throwIfAborted();
    throw e;
  }
  const closed = server.exited.then(() => closeGuard(guard));
  return { server, profile: guard.profile, closed };
}

// launchBare は、会話を始めずに一覧を取るためだけの app-server を、守りなしで起こす。
export async function launchBare(
  exe: string,
  spawn: Spawner,
  opts: StartOptions,
  signal?: AbortSignal,
): Promise<AppServer> {
  signal?.throwIfAborted();
  const server = await openServer(exe, spawn, await untrusted(opts.cwd.toString(), signal), opts, () => {}, signal);
  try {
    await addSkills(server, opts);
  } catch (e) {
    await server.stop(0);
    throw e;
  }
  return server;
}

// openServer は app-server を起こし、やり取りを始められるようにする。取り消されたら止めて signal.reason で投げる。
async function openServer(
  exe: string,
  spawn: Spawner,
  args: readonly string[],
  opts: StartOptions,
  onSpawn: (s: AppServer) => void,
  signal?: AbortSignal,
): Promise<AppServer> {
  signal?.throwIfAborted();
  const server = new AppServer(
    spawn(exe, ["app-server", ...args], { cwd: opts.cwd.toString(), env: mergeEnv(envOf(opts.env)) }),
  );
  onSpawn(server);
  const kill = () => server.kill();
  signal?.addEventListener("abort", kill, { once: true });
  try {
    await server.request("initialize", {
      clientInfo: { name: "tsumugi", version: "0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    server.notify("initialized");
    return server;
  } catch (e) {
    await server.stop(0);
    signal?.throwIfAborted();
    throw e;
  } finally {
    signal?.removeEventListener("abort", kill);
  }
}

async function listHooks(server: AppServer, opts: StartOptions): Promise<HookInfo[]> {
  const res = await server.request("hooks/list", { cwds: [opts.cwd.toString()] });
  return arr(res["data"])
    .flatMap((d) => arr(obj(d)["hooks"]))
    .map(obj)
    .map((h) => ({
      key: str(h["key"]),
      source: str(h["source"]),
      currentHash: str(h["currentHash"]),
      trustStatus: str(h["trustStatus"]),
      enabled: h["enabled"] === true,
    }));
}

async function addSkills(server: AppServer, opts: StartOptions): Promise<void> {
  await server.request("skills/extraRoots/set", { extraRoots: [opts.pluginDir.join("skills").toString()] });
}

async function closeGuard(guard: LaunchGuard): Promise<void> {
  try {
    await guard.close();
  } catch (e) {
    console.warn("Codex の守りを片づけられません", { err: errorText(e) });
  }
}

// untrusted は、作業場所とそのリポの本体を信頼しないものとして渡す引数。リポの .codex の設定とフックを読ませない
// (エージェントが書き換えたものが、守りの外で動くのを防ぐ)。渡さないと、codex が利用者の設定に信頼済みと書くことがある。
async function untrusted(cwd: string, signal?: AbortSignal): Promise<string[]> {
  const dirs = new Set([cwd]);
  try {
    const args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    const res = await run("git", ["-C", cwd, ...args], { signal: withTimeout(signal, gitTimeout) });
    // リードの作業場所はリポでないので、失敗してよい
    if (res.code === 0) dirs.add(path.dirname(path.normalize(trimSpace(res.stdout))));
  } catch (e) {
    signal?.throwIfAborted();
    console.warn("リポの本体の場所を調べられません", { cwd, err: errorText(e) });
  }
  for (const d of dirs) {
    try {
      // native は、Windows の短い名前(RUNNER~1 など)も本当の名前に直す
      dirs.add(realpathSync.native(d));
    } catch {
      // 無いフォルダは、起動のときに失敗する
    }
  }
  // Windows の codex は、フォルダの名前を小文字にして比べる
  if (process.platform === "win32") for (const d of dirs) dirs.add(d.toLowerCase());
  return ["-c", `projects={${[...dirs].map((d) => `${JSON.stringify(d)}={trust_level="untrusted"}`).join(",")}}`];
}

// envOf は "K=V" の並びを名前と値の組にする。
function envOf(env: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    env.map((kv) => {
      const i = kv.indexOf("=");
      return i < 0 ? [kv, ""] : [kv.slice(0, i), kv.slice(i + 1)];
    }),
  );
}
