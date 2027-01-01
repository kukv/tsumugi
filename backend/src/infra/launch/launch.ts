// 利用者が確かめるアプリ(ws_launch)と、サンドボックスの外のコマンド(ws_exec)を、子孫ごと止められるように起動する。
import type * as appexec from "../../app/exec/service";
import type * as applaunch from "../../app/launch/service";
import { errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { type GroupProcess, lookPath, mergeEnv, spawnGroup } from "../proc/proc";

// 残しておく出力の大きさ。道具の返事に載せるので、エージェントが読める量にする。
const outputTail = 8 << 10;
const commandTail = 32 << 10;
// 止めてから、終わらなければ強く止めるまでの猶予。
const defaultStopGraceMs = 5000;

// Programs は app/launch の Programs の実装。サンドボックスは掛けず、アプリの環境変数を渡す。
export class Programs implements applaunch.Programs {
  readonly #stopGraceMs: number;

  constructor(stopGraceMs = defaultStopGraceMs) {
    this.#stopGraceMs = stopGraceMs;
  }

  async start(args: readonly string[], cwd: fspath.Abs): Promise<Program> {
    const [cmd = "", ...rest] = args;
    const env = mergeEnv({});
    // 無いコマンドは、起動のあとの知らせを待たずにここで投げる
    const p = spawnGroup(lookPath(cmd, env), rest, { cwd: cwd.toString(), env });
    return new Program(p, this.#stopGraceMs);
  }
}

// Commands は app/exec の Programs の実装。終わるまで待つコマンドなので、入力は空にする(聞き返して止まらないように)。
export class Commands implements appexec.Programs {
  readonly #stopGraceMs: number;

  constructor(stopGraceMs = defaultStopGraceMs) {
    this.#stopGraceMs = stopGraceMs;
  }

  start(args: readonly string[], cwd: fspath.Abs): Program {
    const [cmd = "", ...rest] = args;
    const env = mergeEnv({});
    const p = spawnGroup(lookPath(cmd, env), rest, { cwd: cwd.toString(), env });
    p.stdin.end();
    return new Program(p, this.#stopGraceMs, commandTail);
  }
}

export class Program implements applaunch.Program, appexec.Program {
  readonly #proc: GroupProcess;
  readonly #stopGraceMs: number;
  readonly #tailSize: number;
  readonly #exited: Promise<void>;
  readonly #closed: Promise<unknown>; // 出力を読み切ったか
  #code: number | undefined;
  #tail: Buffer = Buffer.alloc(0);
  #isCut = false;

  constructor(proc: GroupProcess, stopGraceMs: number, tailSize = outputTail) {
    this.#proc = proc;
    this.#stopGraceMs = stopGraceMs;
    this.#tailSize = tailSize;
    this.#closed = Promise.all([proc.stdout, proc.stderr].map((s) => new Promise((r) => s.once("close", r))));
    // 読み続けないと、パイプが詰まって子が止まる
    proc.stdout.on("data", (b: Buffer) => this.#append(b));
    proc.stderr.on("data", (b: Buffer) => this.#append(b));
    this.#exited = new Promise((resolve) => {
      proc.on("exit", (code) => {
        this.#code = code ?? -1;
        resolve();
      });
      proc.on("error", (e) => {
        // 起動できなかった(pid が無い)ときは exit が来ない
        if (proc.pid !== undefined) return;
        this.#append(Buffer.from(errorText(e)));
        this.#code = -1;
        resolve();
      });
    });
  }

  exitCode(): number | undefined {
    return this.#code;
  }

  // 末尾だけを残すので、先頭で文字が欠けていることがある(壊れた文字は落とす)。
  output(): string {
    return this.#tail.toString("utf8").replace(/^\uFFFD+/, "");
  }

  isCut(): boolean {
    return this.#isCut;
  }

  // 子孫が出力を持ったままでも、spawnGroup が上限つきで閉じる。起動できなかったときは待たない。
  async drain(): Promise<void> {
    await this.#exited;
    if (this.#proc.pid !== undefined) await this.#closed;
  }

  async settle(ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.#exited,
      new Promise<void>((r) => {
        timer = setTimeout(r, ms);
      }),
    ]);
    clearTimeout(timer);
  }

  async stop(): Promise<void> {
    if (this.#code !== undefined) return;
    this.#proc.kill("SIGTERM");
    await this.settle(this.#stopGraceMs);
    if (this.#code !== undefined) return;
    this.#proc.kill("SIGKILL");
    await this.#exited;
  }

  kill(): void {
    this.#proc.killSync();
  }

  #append(b: Buffer): void {
    const all = Buffer.concat([this.#tail, b]);
    const over = all.length - this.#tailSize;
    if (over > 0) this.#isCut = true;
    this.#tail = over > 0 ? all.subarray(over) : all;
  }
}
