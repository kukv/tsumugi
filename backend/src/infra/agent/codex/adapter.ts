// codex app-server で会話を動かす Adapter。
import type { Adapter, Catalog, Process, StartOptions } from "../../../app/session/cli";
import { errorText } from "../../../domain/errors";
import type * as usage from "../../../domain/usage/usage";
import { spawnGroup } from "../../proc/proc";
import { idleStopMs, launch, launchBare, type OpenGuard, type Spawner } from "./launch";
import { CodexProcess, commandsOf } from "./process";
import { listModels, listSkills } from "./thread";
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
    try {
      const server = await launchBare(exe, this.#spawn, opts, signal);
      const kill = () => server.kill();
      signal?.addEventListener("abort", kill, { once: true });
      try {
        const [skills, models] = await Promise.all([listSkills(server, opts.cwd.toString()), listModels(server)]);
        return { commands: commandsOf(skills), models: models.map((m) => m.model) };
      } finally {
        signal?.removeEventListener("abort", kill);
        await server.stop(idleStopMs);
      }
    } catch (e) {
      signal?.throwIfAborted();
      console.warn("Codex のコマンドとモデルの一覧を取れませんでした", { err: errorText(e) });
      return undefined;
    }
  }

  planUsage(_opts: StartOptions, signal?: AbortSignal): Promise<usage.Plan | undefined> {
    return signal?.aborted ? Promise.reject(signal.reason) : Promise.resolve(undefined);
  }
}
