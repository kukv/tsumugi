// codex app-server で会話を動かす Adapter。
import type { Adapter, Catalog, Process, StartOptions } from "../../../app/session/cli";
import { ConflictError, errorText } from "../../../domain/errors";
import type * as usage from "../../../domain/usage/usage";
import { spawnGroup } from "../../proc/proc";
import { unavailable } from "./available";
import type { OpenGuard } from "./guard";
import { idleStopMs, launch, launchBare, type Spawner } from "./launch";
import { CodexProcess, commandsOf } from "./process";
import { type AppServer, ServerError } from "./server";
import { listModels, listSkills, readPlan, requireLogin } from "./thread";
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

  // prepare は、この OS で使えて、codex があり、最低の版(minVersion)以上かを確かめる。Windows ではサンドボックスを渡さない。
  async prepare(opts: StartOptions, signal?: AbortSignal): Promise<StartOptions> {
    const why = unavailable();
    if (why !== undefined) throw new ConflictError(`Codex は ${why}`);
    await requireMinVersion(executable(this.#bin), signal);
    return process.platform === "win32" ? { ...opts, sandbox: undefined } : opts;
  }

  // start は会話を始めるか続きから開く。失敗は、利用者が手を打てるよう理由を添えた ConflictError に包む。
  // codex の出した文には利用者の設定の中身が混ざりうるので、画面に出る文には入れず、ログにだけ残す。
  // 呼び出し元の取り消しは signal.reason で投げる。
  async start(opts: StartOptions, signal?: AbortSignal): Promise<Process> {
    const exe = executable(this.#bin);
    try {
      return await CodexProcess.open(
        opts,
        (scope, onSpawn, s) => launch(exe, this.#spawn, this.#openGuard, { ...opts, sandbox: scope }, onSpawn, s),
        signal,
      );
    } catch (cause) {
      signal?.throwIfAborted();
      if (cause instanceof ConflictError) throw cause;
      console.error("Codex を起動できませんでした", { err: errorText(cause) });
      const why = cause instanceof ServerError ? `: ${cause.shown}` : "";
      throw new ConflictError(
        `Codex を起動できません${why}。ターミナルで codex が起動するかを確かめてください。詳しい理由はログにあります`,
        { cause },
      );
    }
  }

  // catalog は会話を始めずに、使えるスキルとモデルの一覧を取る。モデルは呼ばない。
  // codex が無い、起動できない、ログインしていないときは ConflictError。一覧だけが取れないときは undefined(理由はログに残す)。
  // 呼び出し元の取り消しは signal.reason で投げる。
  async catalog(opts: StartOptions, signal?: AbortSignal): Promise<Catalog | undefined> {
    signal?.throwIfAborted();
    const exe = executable(this.#bin);
    try {
      return await this.#ask(exe, opts, signal, async (server): Promise<Catalog | undefined> => {
        await requireLogin(server);
        try {
          const [skills, models] = await Promise.all([listSkills(server, opts.cwd.toString()), listModels(server)]);
          return { commands: commandsOf(skills), models: models.map((m) => m.model) };
        } catch (e) {
          signal?.throwIfAborted();
          console.warn("Codex のコマンドとモデルの一覧を取れませんでした", { err: errorText(e) });
          return undefined;
        }
      });
    } catch (cause) {
      signal?.throwIfAborted();
      if (cause instanceof ConflictError) throw cause;
      throw new ConflictError(`Codex を起動できません: ${errorText(cause)}`, { cause });
    }
  }

  // planUsage は会話を始めずに、プランの使用率を取る。取れないときは、codex が無いときも投げずに undefined(理由はログに残す)。
  // 呼び出し元の取り消しは、止め終わってから signal.reason で投げる。
  async planUsage(opts: StartOptions, signal?: AbortSignal): Promise<usage.Plan | undefined> {
    signal?.throwIfAborted();
    try {
      return await this.#ask(executable(this.#bin), opts, signal, readPlan);
    } catch (e) {
      signal?.throwIfAborted();
      console.warn("Codex の使用率を取れませんでした", { err: errorText(e) });
      return undefined;
    }
  }

  // ask は app-server を問い合わせのためだけに守りなしで起こし、ask を流してから止める(止め終わるまで待つ)。
  // signal が取り消されたら、すぐ子孫ごと止める。
  async #ask<T>(
    exe: string,
    opts: StartOptions,
    signal: AbortSignal | undefined,
    ask: (server: AppServer) => Promise<T>,
  ): Promise<T> {
    const server = await launchBare(exe, this.#spawn, opts, signal);
    const kill = () => server.kill();
    signal?.addEventListener("abort", kill, { once: true });
    try {
      return await ask(server);
    } finally {
      signal?.removeEventListener("abort", kill);
      await server.stop(idleStopMs);
    }
  }
}
