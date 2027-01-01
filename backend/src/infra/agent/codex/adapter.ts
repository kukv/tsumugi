// codex app-server で会話を動かす Adapter。
import type { Adapter, Catalog, Process, StartOptions } from "../../../app/session/cli";
import { errorText } from "../../../domain/errors";
import type * as usage from "../../../domain/usage/usage";
import { spawnGroup } from "../../proc/proc";
import type { OpenGuard } from "./guard";
import { idleStopMs, launch, launchBare, type Spawner } from "./launch";
import { CodexProcess, commandsOf } from "./process";
import type { AppServer } from "./server";
import { listModels, listSkills, readPlan } from "./thread";
import { executable, requireMinVersion } from "./version";

// CodexAdapter は codex を動かす。openGuard は起動ごとの守りを開く。bin は codex の実行ファイル(名前なら PATH から探す)。
// spawn はテストで差し替える。
// 権限の決め方(permissionMode)は渡さず、利用者の設定に任せる。Claude だけの指定(configRoot、allowedTools など)は使わない。
export class CodexAdapter implements Adapter {
  readonly #openGuard: OpenGuard;
  readonly #bin: string;
  readonly #spawn: Spawner;

  constructor(openGuard: OpenGuard, bin = "codex", spawn: Spawner = spawnGroup) {
    this.#openGuard = openGuard;
    this.#bin = bin;
    this.#spawn = spawn;
  }

  // prepare は codex があり、最低の版(minVersion)以上かを確かめる。Windows ではサンドボックスを渡さない。
  async prepare(opts: StartOptions, signal?: AbortSignal): Promise<StartOptions> {
    await requireMinVersion(executable(this.#bin), signal);
    return process.platform === "win32" ? { ...opts, sandbox: undefined } : opts;
  }

  async start(opts: StartOptions, signal?: AbortSignal): Promise<Process> {
    const exe = executable(this.#bin);
    return CodexProcess.open(
      opts,
      (scope, onSpawn, s) => launch(exe, this.#spawn, this.#openGuard, { ...opts, sandbox: scope }, onSpawn, s),
      signal,
    );
  }

  // catalog は会話を始めずに、使えるスキルとモデルの一覧を取る。モデルは呼ばない。
  // codex が無いときは投げ、答えが無いときは undefined(理由はログに残す)。呼び出し元の取り消しは signal.reason で投げる。
  async catalog(opts: StartOptions, signal?: AbortSignal): Promise<Catalog | undefined> {
    signal?.throwIfAborted();
    const exe = executable(this.#bin);
    return this.#probe(exe, "コマンドとモデルの一覧", opts, signal, async (server): Promise<Catalog> => {
      const [skills, models] = await Promise.all([listSkills(server, opts.cwd.toString()), listModels(server)]);
      return { commands: commandsOf(skills), models: models.map((m) => m.model) };
    });
  }

  // planUsage は会話を始めずに、プランの使用率を取る。codex が無いときも投げずに undefined(理由はログに残す)。
  async planUsage(opts: StartOptions, signal?: AbortSignal): Promise<usage.Plan | undefined> {
    signal?.throwIfAborted();
    let exe: string;
    try {
      exe = executable(this.#bin);
    } catch (e) {
      console.warn("Codex の使用率を取れませんでした", { err: errorText(e) });
      return undefined;
    }
    return this.#probe(exe, "使用率", opts, signal, readPlan);
  }

  // probe は app-server を問い合わせのためだけに守りなしで起こし、ask を流してから止める。
  // 失敗したら、what を添えてログに残し undefined。取り消されたら、止め終わってから signal.reason を投げる。
  async #probe<T>(
    exe: string,
    what: string,
    opts: StartOptions,
    signal: AbortSignal | undefined,
    ask: (server: AppServer) => Promise<T>,
  ): Promise<T | undefined> {
    try {
      const server = await launchBare(exe, this.#spawn, opts, signal);
      const kill = () => server.kill();
      signal?.addEventListener("abort", kill, { once: true });
      try {
        return await ask(server);
      } finally {
        signal?.removeEventListener("abort", kill);
        await server.stop(idleStopMs);
      }
    } catch (e) {
      signal?.throwIfAborted();
      console.warn(`Codex の${what}を取れませんでした`, { err: errorText(e) });
      return undefined;
    }
  }
}
