import type { Options } from "@anthropic-ai/claude-agent-sdk";
// claude を Agent SDK で起動する Adapter。
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { Adapter, Catalog, Process, StartOptions } from "../../../app/session/cli";
import { ConflictError, errorText } from "../../../domain/errors";
import { equalFold } from "../../../domain/strings";
import type * as usage from "../../../domain/usage/usage";
import { remoteDir } from "../../config/config";
import { exitStatus, lookPath, mergeEnv, run, spawnGroup, withTimeout } from "../../proc/proc";
import { plantCommondirs } from "./commondir";
import { guardHooks } from "./hook";
import { prepareLinuxSandbox } from "./linux";
import { envOf, pluginsOf, readRule, sdkOptions } from "./options";
import { ClaudeProcess, type Spawner } from "./process";
import { identityAgents, type SandboxEnv, sandboxSettings } from "./sandbox";
import { defaultToolCache, envFileVar, prepareToolCache, type ToolCache } from "./toolcache";
import { mcpServer, serverName, wsToolsPattern } from "./tools";
import { requireMinVersion } from "./version";

// claude に使わせる Git Bash の場所を渡す環境変数。
const gitBashEnv = "CLAUDE_CODE_GIT_BASH_PATH";
// Windows の claude の PowerShell の道具の名前。
const powerShellTool = "PowerShell";
// エージェントとリードに使わせない道具。worktree を作ったり移ったりすると、ガードの範囲の外で動いてしまう。
const worktreeTools = ["EnterWorktree", "ExitWorktree"];

// ssh -G で SSH のエージェントのソケットを調べるときの上限。
const sshTimeout = 5000;

// 一覧と使用率を取るためだけに起動した claude の返事を待つ上限。
const probeTimeout = 30_000;
// 一覧や使用率を受け取ったあと、claude が自分から終わるのを待つ上限。過ぎたら止める。
const probeStopTimeout = 2000;

const errNoGitBash =
  "Git Bash が見つからないため、エージェントを起動できません。Git for Windows をインストールするか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe のパスを設定して、tsumugi を再起動してください。Scoop で入れた Git なら、パスは %USERPROFILE%\\scoop\\apps\\git\\current\\bin\\bash.exe です。";

// Git for Windows の既定の入れ先の bash.exe。
const defaultGitBash = [
  String.raw`C:\Program Files\Git\bin\bash.exe`,
  String.raw`C:\Program Files (x86)\Git\bin\bash.exe`,
];

// 既定の起動。claude を子孫ごと止められるように起動する(env は SDK が渡す環境変数の全部)。
const defaultSpawn: Spawner = (o) => spawnGroup(o.command, o.args, { cwd: o.cwd, env: o.env, signal: o.signal });

type PrepareSandbox = typeof prepareLinuxSandbox;
const defaultPrepare: PrepareSandbox = process.platform === "linux" ? prepareLinuxSandbox : async () => [];

// ClaudeAdapter は claude を Agent SDK で動かす。bin は claude の実行ファイル(名前なら PATH から探す)。
// spawn はテストで偽のプロセスに差し替える。ssh はサンドボックスで許すソケットを調べる ssh の実行ファイル。
// secrets は読ませない場所(リモート接続の鍵の置き場所)を返す。start のたびに引き、投げたら起動しない。
// prepareSandbox はサンドボックスを掛ける前の確かめと支度(Linux だけ)で、テストでは差し替える。
// toolCache は道具の専用のキャッシュの場所を返す。サンドボックスを掛けるときだけ引く。
export class ClaudeAdapter implements Adapter {
  readonly #bin: string;
  readonly #spawn: Spawner;
  readonly #ssh: string;
  readonly #secrets: () => readonly string[];
  readonly #prepareSandbox: PrepareSandbox;
  readonly #toolCache: () => ToolCache;
  // SSH のエージェントのソケット。サンドボックスを掛ける最初の start で 1 度だけ調べて覚える。
  #sockets: Promise<string[]> | undefined;

  constructor(
    bin = "claude",
    spawn: Spawner = defaultSpawn,
    ssh = "ssh",
    secrets: () => readonly string[] = () => [remoteDir()],
    prepareSandbox: PrepareSandbox = defaultPrepare,
    toolCache: () => ToolCache = defaultToolCache,
  ) {
    this.#bin = bin;
    this.#spawn = spawn;
    this.#ssh = ssh;
    this.#secrets = secrets;
    this.#prepareSandbox = prepareSandbox;
    this.#toolCache = toolCache;
  }

  // prepare は OS ごとの指定を足す。ガードの範囲が有る(エージェントかリード)なら worktree を動かす道具を禁じ、
  // ガードのフックに付ける onFailure: "block" に claude の版が応じるかを、最低の版(minVersion)で確かめる(古いか読めなければ ConflictError)。
  async prepare(opts: StartOptions, signal?: AbortSignal): Promise<StartOptions> {
    if (signal?.aborted) throw signal.reason;
    let o = platformOptions(opts);
    if (o.guard === undefined) return o;
    o = { ...o, disallowedTools: addMissing(o.disallowedTools, worktreeTools) };
    await requireMinVersion(this.#bin, signal);
    return o;
  }

  // start は prepare を通らずに呼ばれても、ガードの範囲が有れば worktree を動かす道具を禁じる。
  // 読ませない場所は、フック、サンドボックス、Claude Code の拒否の決まりの 3 つで塞ぐ(Windows ではサンドボックスが無い)。
  // 道具を渡されたら、その道具の全部(mcp__tsumugi__*)を許可リストに足す。
  // サンドボックスの範囲が有れば、許す SSH のソケットを(最初の 1 度だけ調べて)渡し、Bash に道具の専用のキャッシュを使わせる。
  // Linux では、サンドボックスを掛けられることを先に確かめる(掛けられなければ、入れ方を添えた ConflictError)。
  async start(opts: StartOptions, signal?: AbortSignal): Promise<Process> {
    if (signal?.aborted) throw signal.reason;
    const exe = this.#executable();
    let o =
      opts.guard !== undefined ? { ...opts, disallowedTools: addMissing(opts.disallowedTools, worktreeTools) } : opts;
    const secrets = this.#secrets();
    o = { ...o, disallowedTools: addMissing(o.disallowedTools, secrets.map(readRule)) };
    if (o.tools.length > 0) o = { ...o, allowedTools: addMissing(o.allowedTools, [wsToolsPattern]) };
    let sockets: string[] = [];
    if (o.sandbox !== undefined) {
      this.#sockets ??= agentSockets(this.#ssh);
      sockets = await this.#sockets;
      if (signal?.aborted) throw signal.reason;
    }
    const linux = process.platform === "linux";
    let toolCache = "";
    let hidden: readonly string[] = [];
    let commondirs: string[] = [];
    if (o.sandbox !== undefined) {
      const t = this.#toolCache();
      toolCache = t.dir;
      hidden = await this.#prepareSandbox([t.dir], secrets, signal);
      if (linux) commondirs = await plantCommondirs(o.sandbox.commonDirs ?? [], signal);
      await prepareToolCache(t, mergeEnv(envOf(o.env))[envFileVar] ?? "");
      if (signal?.aborted) throw signal.reason;
      o = { ...o, env: [...o.env, `${envFileVar}=${t.envFile}`] };
    }
    const sandboxEnv: SandboxEnv = { toolCache, sockets, secrets, hidden, commondirs, linux };
    return new ClaudeProcess(
      (parts) =>
        sdkOptions(o, {
          ...parts,
          pathToClaudeCodeExecutable: exe,
          sandboxEnv,
          // ガードは範囲が有れば(エージェントにもリードにも)必ず付ける
          hooks: guardHooks(o.guard, { paths: secrets, home: homedir() }),
          ...(o.tools.length > 0 ? { mcpServers: { [serverName]: mcpServer(o.tools) } } : {}),
        }),
      this.#spawn,
      // 動いているあいだに送り直す範囲も、起動のときと同じ環境で組む。掛けずに起動したもの(Windows と off)には送らない
      o.sandbox !== undefined ? { sandboxSettings: (scope) => sandboxSettings(scope, sandboxEnv) } : {},
    );
  }

  // catalog は claude を一覧を取るためだけに起動し、initialize の返事のコマンドとモデルの一覧を返して止める。
  // モデルは呼ばない。返事の前に終わったか、待つ上限を過ぎたら undefined。呼び出し元の取り消しは signal.reason で投げる。
  async catalog(opts: StartOptions, signal?: AbortSignal): Promise<Catalog | undefined> {
    if (signal?.aborted) throw signal.reason;
    return this.#probe(opts, undefined, async (p): Promise<Catalog | undefined> => {
      const deadline = withTimeout(signal, probeTimeout);
      const got = await untilAborted(p.commands(), deadline);
      if (signal?.aborted) throw signal.reason;
      if (got === undefined) {
        const why = deadline.aborted
          ? "claude からコマンドの一覧が届きません"
          : "claude がコマンドの一覧を返さずに終わりました";
        console.warn("使えるコマンドの一覧を取れませんでした", { err: why });
        return undefined;
      }
      // どちらも同じ initialize の返事から取るので、ここではもう届いている
      const models = await p.models();
      return { commands: got, models: models ?? [] };
    });
  }

  // planUsage は claude を使用率を取るためだけに起動し、プランの使用率を問い合わせて止める。会話は始めない(モデルを呼ばない)。
  // 起動に掛かる時間を問い合わせの上限に含めないよう、initialize の返事を待ってから問い合わせる。
  // 起動できない(claude が無いなど)・返事が無い・取れないときは投げずに undefined(理由はログに残す。上限が使えない契約は残さない)。
  // 呼び出し元の取り消しだけは、claude を止め終わってから signal.reason で投げる。
  async planUsage(opts: StartOptions, signal?: AbortSignal): Promise<usage.Plan | undefined> {
    if (signal?.aborted) throw signal.reason;
    try {
      return await this.#probe(opts, signal, async (p): Promise<usage.Plan | undefined> => {
        const deadline = withTimeout(signal, probeTimeout);
        const ready = await untilAborted(p.commands(), deadline);
        if (signal?.aborted) throw signal.reason;
        if (ready === undefined) {
          const why = deadline.aborted ? "claude から返事が届きません" : "claude が返事をせずに終わりました";
          console.warn("使用率を取れませんでした", { err: why });
          return undefined;
        }
        // 問い合わせの上限(5 秒)を待たずに取り消せるよう、呼び出し元の取り消しでも待つのをやめる
        const got = signal === undefined ? await p.planUsage() : await untilAborted(p.planUsage(), signal);
        if (signal?.aborted) throw signal.reason;
        return got;
      });
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      console.warn("使用率を取れませんでした", { err: errorText(e) });
      return undefined;
    }
  }

  // probe は claude を問い合わせのためだけに起動し、ask を流してから止める(止め終わるまで待つ)。
  // フックと MCP サーバーを読まず、セッションも残さない(probeOptions)。起動できなければ投げる。
  // signal を渡したら、取り消されたときにすぐ子孫ごと同期で止める(アプリが止まるのを待たずに終えても残さない)。
  async #probe<T>(
    opts: StartOptions,
    signal: AbortSignal | undefined,
    ask: (p: ClaudeProcess) => Promise<T>,
  ): Promise<T> {
    // エージェントと同じく OS ごとの指定を足す(Windows では Git Bash の場所)
    const o = platformOptions(opts);
    const exe = this.#executable();
    const p = new ClaudeProcess((parts) => probeOptions(o, { ...parts, pathToClaudeCodeExecutable: exe }), this.#spawn);
    // 記録は使わないが、読まないと溜まり続けるので捨て続ける(stop で閉じる)
    void (async () => {
      for await (const _ of p.events()) {
        // 捨てる
      }
    })();
    const kill = () => p.kill();
    signal?.addEventListener("abort", kill, { once: true });
    try {
      return await ask(p);
    } finally {
      signal?.removeEventListener("abort", kill);
      await p.stop(probeStopTimeout);
    }
  }

  // executable は claude の実行ファイルの絶対パス(SDK の pathToClaudeCodeExecutable)。
  // Windows の spawnGroup は見つからないと同期で投げるので、起動の前に探しておく。
  #executable(): string {
    try {
      return lookPath(this.#bin);
    } catch (e) {
      throw new Error(`claude を起動できません: ${errorText(e)}`, { cause: e });
    }
  }
}

// agentSockets はサンドボックスで許す SSH のエージェントのソケット。環境変数 SSH_AUTH_SOCK のものと、
// `ssh -G github.com` の identityagent(~/.ssh/config の IdentityAgent で指したもの)を、重ねずに並べる。
// ssh が無い・0 でない終了コード・上限(5 秒)を過ぎたときは、投げずに SSH_AUTH_SOCK のものだけにする(理由はログに残す)。
async function agentSockets(ssh: string): Promise<string[]> {
  const auth = process.env["SSH_AUTH_SOCK"] ?? "";
  const out = auth === "" ? [] : [auth];
  try {
    const res = await run(ssh, ["-G", "github.com"], { signal: withTimeout(undefined, sshTimeout) });
    if (res.code !== 0) throw new Error(`${ssh} -G github.com: ${exitStatus(res.code)}`);
    for (const p of identityAgents(res.stdout, homedir())) if (!out.includes(p)) out.push(p);
  } catch (e) {
    console.warn("SSH のエージェントのソケットを調べられませんでした。SSH_AUTH_SOCK のものだけを許します", {
      err: errorText(e),
    });
  }
  return out;
}

// untilAborted は got を待つ。先に deadline が切れたら ok を false にして返す。
function untilAborted<T>(got: Promise<T | undefined>, deadline: AbortSignal): Promise<T | undefined> {
  // もう切れていれば abort は届かないので、すぐ返す
  if (deadline.aborted) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve) => {
    const onAbort = () => resolve(undefined);
    deadline.addEventListener("abort", onAbort, { once: true });
    void got.then((c) => {
      deadline.removeEventListener("abort", onAbort);
      resolve(c);
    });
  });
}

// probeOptions は一覧と使用率を取るためだけに起動するときの Options。
// フック(SessionStart など)と MCP サーバーを読まず、セッションも残さない。スキルとコマンドの設定は普段どおり読む。
// claude.ai のコネクタは MCP の設定の外から読まれるので、環境変数で別に止める。
export function probeOptions(
  opts: StartOptions,
  parts: Pick<Options, "pathToClaudeCodeExecutable" | "spawnClaudeCodeProcess">,
): Options {
  return {
    pathToClaudeCodeExecutable: parts.pathToClaudeCodeExecutable,
    spawnClaudeCodeProcess: parts.spawnClaudeCodeProcess,
    cwd: opts.cwd.toString(),
    plugins: pluginsOf(opts),
    settings: { disableAllHooks: true },
    // コマンドラインで渡す(一覧を取るときは版を確かめないので、stdin で渡すのに要る 2.1.327 より古い claude でも動くように)
    settingsDelivery: "argv",
    strictMcpConfig: true,
    persistSession: false,
    env: mergeEnv({ ...envOf(opts.env), ENABLE_CLAUDEAI_MCP_SERVERS: "false" }),
  };
}

// platformOptions は Windows では Git Bash を Claude Code と同じ順で探し、claude に渡す。見つからなければ ConflictError。
// Windows 以外では何も足さない。
function platformOptions(opts: StartOptions): StartOptions {
  if (process.platform !== "win32") return opts;
  const bash = findGitBash((k) => process.env[k] ?? "", lookPathReal, isFile);
  return windowsOptions(opts, bash);
}

// windowsOptions は Windows の claude に、見つけた Git Bash を使わせ、PowerShell の道具を止める指定を足す。元の指定は変えない。
// サンドボックスは渡さない(Claude Code のサンドボックスは Windows では使えない)。
export function windowsOptions(opts: StartOptions, bash: string): StartOptions {
  return {
    ...opts,
    sandbox: undefined,
    env: [...opts.env, `${gitBashEnv}=${bash}`, "CLAUDE_CODE_USE_POWERSHELL_TOOL=0"],
    disallowedTools: addMissing(opts.disallowedTools, [powerShellTool]),
  };
}

// addMissing は list に無いものだけを後ろに足した新しい配列を返す。
function addMissing(list: readonly string[], add: readonly string[]): string[] {
  const out = [...list];
  for (const t of add) if (!out.includes(t)) out.push(t);
  return out;
}

// findGitBash は Claude Code と同じ順で Git Bash を探す: 環境変数 CLAUDE_CODE_GIT_BASH_PATH(名前が bash か sh で、ファイルがあるときだけ)
// → 既定の入れ先の 2 か所 → PATH の git のある Git の bin\bash.exe(git の場所から親へ 3 段まで上る。node_modules と .venv の下の git は使わない)。
// lookPath はリンクを解いた実体の場所を返し、見つからなければ投げる。見つからなければ ConflictError。
// パスは Windows の形として扱う(path.win32)。
// Scoop の shim(PATH の git.exe の隣の git.shim に書かれた本体の場所)はたどらない。Claude Code と同じ探し方のままにする(利用者の判断)。
export function findGitBash(
  getenv: (name: string) => string,
  lookPathFn: (name: string) => string,
  exists: (p: string) => boolean,
): string {
  const p = getenv(gitBashEnv);
  if (p !== "" && isShellName(path.win32.basename(p)) && exists(p)) return p;
  for (const d of defaultGitBash) {
    if (exists(d)) return d;
  }
  let git = "";
  try {
    git = lookPathFn("git");
  } catch {
    // git も無い
  }
  if (git !== "" && !underToolDir(git)) {
    let dir = path.win32.dirname(git);
    // git のあるフォルダと、その親を 3 段まで
    for (let i = 0; i < 4; i++) {
      const bash = path.win32.join(dir, "bin", "bash.exe");
      if (exists(bash)) return bash;
      dir = path.win32.dirname(dir);
    }
  }
  throw new ConflictError(errNoGitBash);
}

function isShellName(name: string): boolean {
  return ["bash.exe", "sh.exe", "bash", "sh"].some((n) => equalFold(n, name));
}

// underToolDir は p が node_modules か .venv の下にあるか。そこの git は Git for Windows ではないので使わない。
function underToolDir(p: string): boolean {
  return p.split(/[\\/]/).some((e) => equalFold(e, "node_modules") || equalFold(e, ".venv"));
}

// lookPathReal は PATH から name を探し、リンクを解いた実体の場所を返す(解けなければ見つけた場所のまま)。
function lookPathReal(name: string): string {
  const p = lookPath(name);
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function isFile(p: string): boolean {
  try {
    return !statSync(p).isDirectory();
  } catch {
    return false;
  }
}
