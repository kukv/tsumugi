// 外のコマンド(git・gh・ghq・ログインシェル・claude)を起動する(Go の os/exec に当たる)。infra はこれだけを通してコマンドを流す。
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { statSync } from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { quote } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { toLower } from "../../domain/strings";

// コマンドが終わったあと、子(ssh など)が受け継いだ出力が閉じられるのを待つ上限(Go の cmd.WaitDelay)。
// 過ぎたら、それまでに読めた分で終わりにする。Go の git と gh の waitDelay と同じ 2 秒。
const waitDelay = 2000;

export type RunOptions = {
  // コマンドを流すディレクトリ(Go の cmd.Dir)。無ければこのプロセスの作業ディレクトリ。
  readonly cwd?: string;
  // このプロセスの環境変数に足すもの(Go の cmd.Env = append(os.Environ(), env...))。同じ名前は上書きする。
  readonly env?: Readonly<Record<string, string>>;
  // 標準入力に渡す文字列(Go の cmd.Stdin)。無ければ空の入力。
  readonly stdin?: string;
  // 取り消すと子のプロセスを止め、signal.reason で投げる(Go の exec.CommandContext)。
  readonly signal?: AbortSignal;
};

export type RunResult = {
  // 終了コード。シグナルで止まったときは -1(Go の ExitCode())。
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
};

// cmd を、シェルを通さずに args をそのまま渡して流す。標準出力と標準エラーは UTF-8 として読む。
// 終了コードが 0 でなくても投げない(結果の code で見る)。起動できなかったときと、取り消されたときは投げる。
// 取り消しのエラーは signal.reason(既定は name が "AbortError" の DOMException、AbortSignal.timeout なら "TimeoutError")。
// 止めるのは起動した子だけで、孫は止めない(Go の git と gh の起動と同じ)。
// Windows では PATH の上の .exe だけを探し、作業ディレクトリは探さない(lookPath)。
export function run(cmd: string, args: readonly string[], opts: RunOptions = {}): Promise<RunResult> {
  const { signal } = opts;
  if (signal?.aborted) return Promise.reject(signal.reason);
  const env = mergeEnv(opts.env ?? {});
  let file = cmd;
  if (process.platform === "win32") {
    try {
      file = lookPath(cmd, env);
    } catch (e) {
      return Promise.reject(e);
    }
  }
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: opts.cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: [opts.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    // 決着したあとは溜めない
    child.stdout?.on("data", (b: Buffer) => {
      if (!settled) out.push(b);
    });
    child.stderr?.on("data", (b: Buffer) => {
      if (!settled) errOut.push(b);
    });

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (f: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      // 親の側のパイプを閉じる(Go の WaitDelay と同じ。出力を持ったままの孫は、書けば EPIPE で終わる)
      child.stdout?.destroy();
      child.stderr?.destroy();
      f();
    };
    const result = (): RunResult => ({
      code: exitCode ?? -1,
      stdout: Buffer.concat(out).toString("utf8"),
      stderr: Buffer.concat(errOut).toString("utf8"),
    });

    let exitCode: number | null = null;
    let exited = false;
    let aborted = false;
    // 取り消されたら子を止め、子が終わるのを待ってから投げる(投げたときに子が残っていないように)
    const onAbort = () => {
      aborted = true;
      child.kill("SIGKILL");
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (e) => {
      // 起動に失敗した。起動したあとの kill の失敗などはここに来ても子の終わりを待つ
      if (exited || child.pid !== undefined) return;
      finish(() => reject(new Error(`exec: ${quote(cmd)}: ${e.message}`, { cause: e })));
    });
    child.on("exit", (code) => {
      exited = true;
      exitCode = code;
      if (aborted) {
        finish(() => reject(signal?.reason));
        return;
      }
      // 出力が閉じるのを待つ。孫が出力を持ったままなら waitDelay で切り上げる
      timer = setTimeout(() => finish(() => resolve(result())), waitDelay);
    });
    // ふつうは exit のあとに来る。取り消したときは、exit より先に来ても投げる
    child.on("close", () => finish(() => (aborted ? reject(signal?.reason) : resolve(result()))));

    if (child.stdin) {
      // 子が読まずに終わったときの EPIPE は無視する(Go の exec も標準入力の EPIPE を失敗にしない)
      child.stdin.on("error", () => {});
      child.stdin.end(opts.stdin);
    }
  });
}

// このプロセスの環境変数に extra を重ねる。Windows では環境変数の名前の大文字と小文字を区別しないので、
// 同じ名前を別の書き方で持たないよう、extra と同じ名前のものを先に落とす(Go の exec の dedupEnv と同じ)。
// claude の起動(Agent SDK の Options.env)でも使う。
export function mergeEnv(extra: Readonly<Record<string, string>>): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) base[k] = v;
  }
  if (process.platform === "win32") {
    const names = new Set(Object.keys(extra).map(toLower));
    for (const k of Object.keys(base)) {
      if (names.has(toLower(k))) delete base[k];
    }
  }
  return { ...base, ...extra };
}

// cmd の実行ファイルを PATH(env のもの)から探し、パスを返す(Go の exec.LookPath に当たる)。見つからなければ投げる。
// 作業ディレクトリは探さない(Go の ErrDot と同じく、利用者のリポの中に置かれた gh などを起動しないため)。
// PATH の空の項目と相対のディレクトリも見ない。cmd に区切りがあれば、探さずにそのまま使う。
// 調べられない項目(ファイルを指す、権限が無い、名前に使えない文字があるなど)は、Go と同じく飛ばして次を見る。
export function lookPath(cmd: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  return process.platform === "win32" ? lookPathWindows(cmd, env) : lookPathPosix(cmd, env);
}

// POSIX では、PATH の上の、ディレクトリでなく実行の権限(どれかの x)が付いたファイルを探す(Go の findExecutable と同じ)。
function lookPathPosix(cmd: string, env: Readonly<Record<string, string | undefined>>): string {
  if (cmd.includes("/")) return cmd;
  for (const dir of (env["PATH"] ?? "").split(":")) {
    if (!path.posix.isAbsolute(dir)) continue;
    const file = path.posix.join(dir, cmd);
    try {
      const st = statSync(file);
      if (!st.isDirectory() && (st.mode & 0o111) !== 0) return file;
    } catch {
      // 次の項目を見る
    }
  }
  throw new Error(`exec: ${quote(cmd)}: executable file not found in $PATH`);
}

// Windows では .exe だけを探し、.cmd と .bat は起動しない。区切りは \ / :。拡張子があれば .exe を足さない。
// 環境変数の名前は大文字と小文字を区別しない。
function lookPathWindows(cmd: string, env: Readonly<Record<string, string | undefined>>): string {
  if (/[\\/:]/.test(cmd)) return cmd;
  const name = path.win32.extname(cmd) === "" ? `${cmd}.exe` : cmd;
  const pathKey = Object.keys(env).find((k) => toLower(k) === "path");
  const dirs = (pathKey === undefined ? "" : (env[pathKey] ?? "")).split(";").map((d) => d.replaceAll('"', ""));
  for (const dir of dirs) {
    if (!fspath.isAbs(dir, path.win32)) continue;
    const file = path.win32.join(dir, name);
    try {
      if (statSync(file).isFile()) return file;
    } catch {
      // 次の項目を見る
    }
  }
  throw new Error(`exec: ${quote(cmd)}: executable file not found in %PATH%`);
}

// 子が終わったあと、残った子孫に SIGTERM を送ってから SIGKILL を送るまでの猶予(Go の groupGrace)。
const groupGrace = 1000;

export type GroupOptions = {
  // コマンドを流すディレクトリ。無ければこのプロセスの作業ディレクトリ。
  readonly cwd?: string;
  // 子の環境変数の全部(run と違い、このプロセスの環境変数に重ねない。Agent SDK の SpawnOptions.env と同じ)。
  // 値が undefined の名前は渡さない。
  readonly env: Readonly<Record<string, string | undefined>>;
  // 取り消すと、子孫ごと SIGTERM で止める(Node の spawn の signal と同じ既定のシグナル)。
  readonly signal?: AbortSignal;
};

type ExitListener = (code: number | null, signal: NodeJS.Signals | null) => void;
type ErrorListener = (error: Error) => void;

// spawnGroup で起動した、子孫ごと止められるプロセス。Agent SDK の SpawnedProcess を満たす形にしてある
// (stdin・stdout・killed・exitCode・signalCode・kill・on/once/off の "exit" と "error")。
// exit を知らせるのは、残った子孫を片づけたあと(Go の run が group.end のあとに exited を閉じるのと同じ)。
// exitCode と signalCode も、exit を知らせるまでは null。
export class GroupProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly #child: ChildProcess;
  readonly #events = new EventEmitter();
  #killed = false;
  #exitCode: number | null = null;
  #signalCode: NodeJS.Signals | null = null;

  constructor(child: ChildProcess, signal: AbortSignal | undefined) {
    this.#child = child;
    // stdio はすべて pipe で起動するので、どれも有る
    this.stdin = child.stdin as Writable;
    this.stdout = child.stdout as Readable;
    this.stderr = child.stderr as Readable;
    // 子が読まずに終わったときの EPIPE で落ちないようにする(使う側の listener にも届く)
    this.stdin.on("error", () => {});

    const onAbort = () => this.kill("SIGTERM");
    child.on("error", (e) => {
      if (this.#events.listenerCount("error") > 0) this.#events.emit("error", e);
      else console.warn("子のプロセスのエラー", { err: message(e) });
    });
    child.on("exit", (code, sig) => {
      signal?.removeEventListener("abort", onAbort);
      void this.#end().then(() => {
        this.#exitCode = code;
        this.#signalCode = sig;
        this.#events.emit("exit", code, sig);
        // 子孫が出力を持ったままでも、waitDelay で親の側のパイプを閉じる(Go の cmd.WaitDelay)
        const timer = setTimeout(() => {
          this.stdout.destroy();
          this.stderr.destroy();
        }, waitDelay);
        timer.unref();
      })
        // exit の listener が投げても、拒否を拾われないまま残さない
        .catch((e: unknown) => console.error("子のプロセスの終わりを知らせられませんでした", { err: message(e) }));
    });
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  get killed(): boolean {
    return this.#killed;
  }

  get exitCode(): number | null {
    return this.#exitCode;
  }

  get signalCode(): NodeJS.Signals | null {
    return this.#signalCode;
  }

  // 子と、その子孫をまとめて止める。送れたら true。起動していない・もう終わったときは false。
  // POSIX はプロセスグループに sig を送る。Windows は sig に関わらず taskkill /T /F で木ごと止める
  // (終わるのを待たずに true を返す。taskkill の失敗はログに残す)。
  kill(sig: NodeJS.Signals = "SIGTERM"): boolean {
    const pid = this.#child.pid;
    if (pid === undefined || this.#child.exitCode !== null || this.#child.signalCode !== null) return false;
    if (process.platform === "win32") {
      run("taskkill", ["/T", "/F", "/PID", String(pid)]).then(
        (r) => {
          if (r.code !== 0) console.warn("taskkill で claude を止められません", { pid, err: r.stderr });
        },
        (e: unknown) => console.warn("taskkill を起動できません", { pid, err: message(e) }),
      );
    } else {
      try {
        process.kill(-pid, sig);
      } catch {
        return false;
      }
    }
    this.#killed = true;
    return true;
  }

  // killSync は kill と同じく子孫ごと止めるが、Windows でも送り終えてから戻る(片づけが上限に当たったときに使う)。
  // 上限に当たったあとはすぐ quit に進むので、kill の非同期の taskkill は流れ切らない。
  // POSIX はグループに SIGKILL を送る。Windows は taskkill /T /F を同期で流す。起動していない・もう終わったときは何もしない。投げない。
  killSync(): void {
    const pid = this.#child.pid;
    if (pid === undefined || this.#child.exitCode !== null || this.#child.signalCode !== null) return;
    if (process.platform === "win32") {
      // run と同じく、PATH を自分で歩いて絶対パスで起動する(作業ディレクトリの taskkill.exe を起動しない)
      let file: string;
      try {
        file = lookPath("taskkill");
      } catch (e) {
        console.warn("taskkill を起動できません", { pid, err: message(e) });
        return;
      }
      const r = spawnSync(file, ["/T", "/F", "/PID", String(pid)], { windowsHide: true, encoding: "utf8", timeout: 5000 });
      if (r.error !== undefined) {
        console.warn("taskkill を起動できません", { pid, err: message(r.error) });
        return;
      }
      if (r.status !== 0) console.warn("taskkill で claude を止められません", { pid, err: r.stderr });
    } else if (!signalGroup(pid, "SIGKILL")) {
      return;
    }
    this.#killed = true;
  }

  on(event: "exit", listener: ExitListener): this;
  on(event: "error", listener: ErrorListener): this;
  on(event: "exit" | "error", listener: ExitListener | ErrorListener): this {
    this.#events.on(event, listener);
    return this;
  }

  once(event: "exit", listener: ExitListener): this;
  once(event: "error", listener: ErrorListener): this;
  once(event: "exit" | "error", listener: ExitListener | ErrorListener): this {
    this.#events.once(event, listener);
    return this;
  }

  off(event: "exit", listener: ExitListener): this;
  off(event: "error", listener: ErrorListener): this;
  off(event: "exit" | "error", listener: ExitListener | ErrorListener): this {
    this.#events.off(event, listener);
    return this;
  }

  // 子が終わったあと、残った子孫を SIGTERM → 猶予 → SIGKILL の順で止める(Go の unixGroup.end)。
  // 子の pid はもう回収済みだが、グループに誰か残っているあいだはグループの ID は使い回されない。
  // Windows では何もしない(子が終わると木のつながりが切れ、taskkill /T で孫を辿れないため)。
  async #end(): Promise<void> {
    const pid = this.#child.pid;
    if (process.platform === "win32" || pid === undefined) return;
    if (!signalGroup(pid, "SIGTERM")) return;
    const deadline = Date.now() + groupGrace;
    while (Date.now() < deadline) {
      if (!signalGroup(pid, 0)) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    signalGroup(pid, "SIGKILL");
  }
}

// グループ pgid の全体に sig を送る。もう誰もいなければ(送れなければ) false。
function signalGroup(pgid: number, sig: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pgid, sig);
    return true;
  } catch {
    return false;
  }
}

// claude を、子孫(MCP サーバーや道具のコマンド)ごと止められるように起動する。stdin・stdout・stderr はパイプ。
// POSIX は detached で起動して新しいプロセスグループの長にする(Go の Setpgid)。
// Windows は Job Object を使わず、止めるときに taskkill /T /F で木ごと止める(アプリが落ちたときは孫が残りうる)。
// Windows では PATH(env のもの)の上の .exe だけを探す(lookPath)。見つからなければ投げる。
// 起動の失敗(無いコマンドなど)は "error" で知らせる。
export function spawnGroup(cmd: string, args: readonly string[], opts: GroupOptions): GroupProcess {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.env)) {
    if (v !== undefined) env[k] = v;
  }
  const file = process.platform === "win32" ? lookPath(cmd, env) : cmd;
  const child = spawn(file, args, {
    cwd: opts.cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  });
  return new GroupProcess(child, opts.signal);
}

// 以下は run を呼ぶ側(git・gh・ghq・ログインシェル)で共有する補助。

// Go の context.WithTimeout(ctx, ms)。
export function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return signal === undefined ? t : AbortSignal.any([signal, t]);
}

// Go の exec.ExitError の文。シグナルで止まったとき(code が -1)はシグナルの名前が分からないので、終了コードのまま書く。
export function exitStatus(code: number): string {
  return `exit status ${code}`;
}

// エラーの name(取り消しの "AbortError"、時間切れの "TimeoutError" など)。Error でも DOMException でもなければ空。
export function errorName(e: unknown): string {
  return e instanceof Error || e instanceof DOMException ? e.name : "";
}

// Go の err.Error()。Error でない値はそのまま文字列にする。
export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
