// 外のコマンド(git・gh・ghq・ログインシェル・claude)を起動する。infra はこれだけを通してコマンドを流す。
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { statSync } from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { errorText, quote } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import { toLower } from "../../domain/strings";
import { ancestors, gitBashTargets, posixTargets } from "./descendants";

// コマンドが終わったあと、子(ssh など)が受け継いだ出力が閉じられるのを待つ上限。
// 過ぎたら、それまでに読めた分で終わりにする。git と gh で 2 秒。
const waitDelay = 2000;

export type RunOptions = {
  // コマンドを流すディレクトリ。無ければこのプロセスの作業ディレクトリ。
  readonly cwd?: string;
  // このプロセスの環境変数に足すもの。同じ名前は上書きする。
  readonly env?: Readonly<Record<string, string>>;
  // 標準入力に渡す文字列。無ければ空の入力。
  readonly stdin?: string;
  // 取り消すと子のプロセスを止め、signal.reason で投げる。
  readonly signal?: AbortSignal;
};

export type RunResult = {
  // 終了コード。シグナルで止まったときは -1。
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
};

// cmd を、シェルを通さずに args をそのまま渡して流す。標準出力と標準エラーは UTF-8 として読む。
// 終了コードが 0 でなくても投げない(結果の code で見る)。起動できなかったときと、取り消されたときは投げる。
// 起動できなかったときのエラーは exec: "<cmd>": <理由> の Error(元のエラーは cause)。
// 取り消しのエラーは signal.reason(既定は name が "AbortError" の DOMException、AbortSignal.timeout なら "TimeoutError")。
// 止めるのは起動した子だけで、孫は止めない。
// Windows では PATH の上の .exe だけを探し、作業ディレクトリは探さない(lookPath)。POSIX は spawn の探し方のまま。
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
      // 親の側のパイプを閉じる(出力を持ったままの孫は、書けば EPIPE で終わる)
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
      // 出力が閉じるのを待つ。孫が出力を持ったままなら waitDelay で切り上げる。
      // この待ちのあいだに取り消されたら、出力が先に閉じれば signal.reason で投げ、waitDelay が先なら結果を返す
      timer = setTimeout(() => finish(() => resolve(result())), waitDelay);
    });
    // ふつうは exit のあとに来る。取り消したときは、exit より先に来ても投げる
    child.on("close", () => finish(() => (aborted ? reject(signal?.reason) : resolve(result()))));

    if (child.stdin) {
      // 子が読まずに終わったときの EPIPE は無視する(標準入力の EPIPE は失敗にしない)
      child.stdin.on("error", () => {});
      child.stdin.end(opts.stdin);
    }
  });
}

// このプロセスの環境変数に extra を重ねる。Windows では環境変数の名前の大文字と小文字を区別しないので、
// 同じ名前を別の書き方で持たないよう、extra と同じ名前のものを先に落とす。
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

// cmd の実行ファイルを PATH(env のもの)から探し、パスを返す。見つからなければ投げる。
// 作業ディレクトリは探さない(利用者のリポの中に置かれた gh などを起動しないため)。
// PATH の空の項目と相対のディレクトリも見ない。cmd に区切りがあれば、探さずにそのまま使う。
// 調べられない項目(ファイルを指す、権限が無い、名前に使えない文字があるなど)は、飛ばして次を見る。
export function lookPath(cmd: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  return process.platform === "win32" ? lookPathWindows(cmd, env) : lookPathPosix(cmd, env);
}

// POSIX では、PATH の上の、ディレクトリでなく実行の権限(どれかの x)が付いたファイルを探す。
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
// 環境変数の名前は大文字と小文字を区別しない。signal を受ける run の中からも呼ぶが、PATH の項目は同期の statSync で調べる。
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

// 子が終わったあと、残った子孫に SIGTERM を送ってから SIGKILL を送るまでの猶予。
const groupGrace = 1000;

// 子孫を調べる ps を待つ上限。同期で待ち、アプリの終了の上限では 1 体ずつ順に止めるので、短くする。
// CI では macOS で 30ms、Windows で 50ms までに終わった。その 10 倍ほどあれば、混んだ PC でも足りる。過ぎたら、調べずに止める。
const listTimeout = 500;
// 調べて分かった Windows の子孫を止める taskkill を待つ上限。CI では 100ms までに終わった。
const restTimeout = 1000;

export type GroupOptions = {
  // コマンドを流すディレクトリ。無ければこのプロセスの作業ディレクトリ。
  readonly cwd?: string;
  // 子の環境変数の全部(run と違い、このプロセスの環境変数に重ねない。Agent SDK の SpawnOptions.env と同じ)。
  // 値が undefined の名前は渡さない。
  readonly env: Readonly<Record<string, string | undefined>>;
  // 取り消すと、子孫ごと SIGTERM で止める(Node の spawn の signal と同じ既定のシグナル)。
  readonly signal?: AbortSignal;
  // 子がコマンドを動かす Git Bash(bash.exe)の場所。渡すと、Windows で止めるときに、Git Bash の中で起きた子孫も止める。
  readonly gitBash?: string;
};

type ExitListener = (code: number | null, signal: NodeJS.Signals | null) => void;
type ErrorListener = (error: Error) => void;

// spawnGroup で起動した、子孫ごと止められるプロセス。Agent SDK の SpawnedProcess を満たす形にしてある
// (stdin・stdout・killed・exitCode・signalCode・kill・on/once/off の "exit" と "error")。
// exit を知らせるのは、残った子孫を片づけたあと。
// exitCode と signalCode も、exit を知らせるまでは null。
export class GroupProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly #child: ChildProcess;
  readonly #gitBash: string | undefined;
  readonly #events = new EventEmitter();
  #killed = false;
  #exitCode: number | null = null;
  #signalCode: NodeJS.Signals | null = null;

  constructor(child: ChildProcess, signal: AbortSignal | undefined, gitBash?: string) {
    this.#child = child;
    this.#gitBash = gitBash;
    // stdio はすべて pipe で起動するので、どれも有る
    this.stdin = child.stdin as Writable;
    this.stdout = child.stdout as Readable;
    this.stderr = child.stderr as Readable;
    // 子が読まずに終わったときの EPIPE で落ちないようにする(使う側の listener にも届く)
    this.stdin.on("error", () => {});

    const onAbort = () => this.kill("SIGTERM");
    child.on("error", (e) => {
      if (this.#events.listenerCount("error") > 0) this.#events.emit("error", e);
      else console.warn("子のプロセスのエラー", { err: errorText(e) });
    });
    child.on("exit", (code, sig) => {
      signal?.removeEventListener("abort", onAbort);
      void this.#end()
        .then(() => {
          this.#exitCode = code;
          this.#signalCode = sig;
          this.#events.emit("exit", code, sig);
          // 子孫が出力を持ったままでも、waitDelay で親の側のパイプを閉じる
          const timer = setTimeout(() => {
            this.stdout.destroy();
            this.stderr.destroy();
          }, waitDelay);
          timer.unref();
        })
        // exit の listener が投げても、拒否を拾われないまま残さない
        .catch((e: unknown) => console.error("子のプロセスの終わりを知らせられませんでした", { err: errorText(e) }));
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
  // POSIX は、SIGKILL なら killSync と同じに止め、ほかはプロセスグループに sig を送る。
  // Windows は sig に関わらず強制で止める。Git Bash の場所があれば killSync と同じに、無ければ taskkill /T /F で木ごと止める
  // (終わるのを待たずに true を返す。taskkill の失敗はログに残す)。
  kill(sig: NodeJS.Signals = "SIGTERM"): boolean {
    const pid = this.#child.pid;
    if (pid === undefined || this.#child.exitCode !== null || this.#child.signalCode !== null) return false;
    if (process.platform === "win32" ? this.#gitBash !== undefined : sig === "SIGKILL") {
      if (!killTree(pid, this.#gitBash)) return false;
    } else if (process.platform === "win32") {
      run("taskkill", ["/T", "/F", "/PID", String(pid)]).then(
        (r) => {
          if (r.code !== 0) console.warn("taskkill で子のプロセスを止められません", { pid, err: r.stderr });
        },
        (e: unknown) => console.warn("taskkill を起動できません", { pid, err: errorText(e) }),
      );
    } else if (!signalGroup(pid, sig)) {
      return false;
    }
    this.#killed = true;
    return true;
  }

  // killSync は子を、別のプロセスグループに移った子孫も含めて、強制で止める。同期で、送り終えてから戻る
  // (アプリの終了の上限に当たったときは、このあとすぐ quit に進むので、非同期では流れ切らない)。
  // 親が先に終わって切り離されたものは、子孫だと確かめられないので止めない。
  // 起動していない・もう終わったときは何もしない。投げない。
  killSync(): void {
    const pid = this.#child.pid;
    if (pid === undefined || this.#child.exitCode !== null || this.#child.signalCode !== null) return;
    if (killTree(pid, this.#gitBash)) this.#killed = true;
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

  // 子が終わったあと、残った子孫を SIGTERM → 猶予 → SIGKILL の順で止める。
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

// readSync は file を同期で流し、標準出力を返す。起動できない、ms を過ぎた、0 以外で終わったときは投げる。
export function readSync(file: string, args: readonly string[], ms: number): string {
  const r = spawnSync(file, args, { windowsHide: true, encoding: "utf8", timeout: ms, killSignal: "SIGKILL" });
  if (r.error !== undefined) throw r.error;
  if (r.status !== 0) throw new Error(`${file}: ${exitStatus(r.status ?? -1)}: ${r.stderr}`);
  return r.stdout;
}

// killTree は root を子孫ごと、同期で強制で止める。送れなければ false。投げない。
function killTree(root: number, gitBash: string | undefined): boolean {
  return process.platform === "win32" ? killWindowsTree(root, gitBash) : killPosixTree(root);
}

const posixList = () => readSync("/bin/ps", ["-axo", "pid=,ppid=,pgid="], listTimeout);

// killPosixTree はグループ root と、root の子孫を SIGKILL で止める。グループにもう誰もいなければ false。
// 調べるあいだに root が子を増やしたり、終わって親子のつながりが切れたりしないよう、先に SIGSTOP で止める。
// 調べるのに失敗しても(list が投げても)、止まったままのものを残さないよう、グループへの SIGKILL までは必ず進む。
export function killPosixTree(root: number, list: () => string = posixList): boolean {
  if (!signalGroup(root, "SIGSTOP")) return false;
  try {
    for (const target of posixTargets(list(), root)) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        // もう終わった
      }
    }
  } catch (e) {
    console.warn("子孫を調べられないので、プロセスグループだけを止めます", { pid: root, err: errorText(e) });
  } finally {
    signalGroup(root, "SIGKILL");
  }
  return true;
}

// killWindowsTree は taskkill /T /F で root を木ごと止める。taskkill を起動できなければ false。
// Git Bash がコマンドを起こすと、あいだのプロセスが先に終わって Windows の親子が切れ、taskkill はその先をたどれない。
// gitBash があれば、止める前に Git Bash の一覧を控え、その親子でたどれる子孫も止める。調べられなければ、taskkill だけで終える。
function killWindowsTree(root: number, gitBash: string | undefined): boolean {
  const own = ownLine;
  let list: string | undefined;
  if (gitBash !== undefined) {
    try {
      if (own === undefined) throw new Error("tsumugi の親のプロセスがまだ分かりません");
      list = readSync(gitBashPs(gitBash), ["-el"], listTimeout);
    } catch (e) {
      console.warn("Git Bash の子孫を調べられません", { pid: root, err: errorText(e) });
    }
  }
  const killed = taskkill([root], 5000);
  if (killed === undefined) return false;
  if (killed.status !== 0) {
    console.warn("taskkill で子のプロセスを止められません", { pid: root, err: killed.output.toString("utf8") });
  }
  if (list === undefined || own === undefined) return true;
  const rest = gitBashTargets(list, killed.output, root, own);
  if (rest === undefined) console.warn("taskkill の出力を読めません", { pid: root });
  // 短いコマンドは控えたあとに自分で終わっているので、止められないものがあってもログに残さない
  else if (rest.length > 0) taskkill(rest, restTimeout);
  return true;
}

// taskkill は pids を木ごと強制で止め、終了コードと出力(標準出力と標準エラー)を返す。起動できないか ms を過ぎたら undefined。
// run と同じく、PATH を自分で歩いて絶対パスで起動する(作業ディレクトリの taskkill.exe を起動しない)。
function taskkill(pids: readonly number[], ms: number): { status: number | null; output: Buffer } | undefined {
  try {
    const args = ["/T", "/F", ...pids.flatMap((p) => ["/PID", String(p)])];
    const r = spawnSync(lookPath("taskkill"), args, { windowsHide: true, timeout: ms });
    if (r.error !== undefined) throw r.error;
    return { status: r.status, output: Buffer.concat([r.stdout, r.stderr]) };
  } catch (e) {
    console.warn("taskkill を起動できません", { pids, err: errorText(e) });
    return undefined;
  }
}

// gitBashPs は bash.exe の場所から、同じ Git の ps.exe の場所を返す。無ければ投げる。
function gitBashPs(bash: string): string {
  const dir = path.win32.dirname(bash);
  for (const file of [path.win32.join(dir, "ps.exe"), path.win32.join(dir, "..", "usr", "bin", "ps.exe")]) {
    if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  }
  throw new Error(`ps.exe がありません: ${bash}`);
}

// tsumugi 自身と、親をたどったプロセスの pid(Windows だけ)。止めるものから必ず除く。まだ調べていなければ undefined。
// PowerShell を起こすので遅く、止めるときの同期の処理では待てない。アプリが動くあいだ変わらない値なので、1 度だけ先に調べて覚える。
let ownLine: ReadonlySet<number> | undefined;
let findingOwnLine: Promise<void> | undefined;

// findOwnLine は ownLine を調べる。調べられなければログに残し、次に呼ばれたときにまた調べる。投げない。
export function findOwnLine(): Promise<void> {
  findingOwnLine ??= (async () => {
    try {
      // .NET をじかに使う。Get-CimInstance はモジュールを読み込むので、PowerShell のキャッシュが無いと 10 秒以上かかる
      const query = "[wmisearcher]'SELECT ProcessId, ParentProcessId FROM Win32_Process'";
      const script = `foreach ($p in (${query}).Get()) { "$($p['ProcessId']) $($p['ParentProcessId'])" }`;
      const args = ["-NoProfile", "-NonInteractive", "-Command", script];
      const r = await run("powershell", args, { signal: AbortSignal.timeout(30_000) });
      const found = ancestors(r.stdout, process.pid);
      // 自分の親は必ず居る。1 つしか無ければ、一覧を読めていない
      if (found.size < 2) throw new Error(`${exitStatus(r.code)}: ${r.stderr}`);
      ownLine = found;
    } catch (e) {
      console.warn("tsumugi の親のプロセスを調べられません", { err: errorText(e) });
      findingOwnLine = undefined;
    }
  })();
  return findingOwnLine;
}

// claude を、子孫(MCP サーバーや道具のコマンド)ごと止められるように起動する。stdin・stdout・stderr はパイプ。
// POSIX は detached で起動して新しいプロセスグループの長にする。
// Windows は Job Object を使わず、止めるときに taskkill /T /F で木ごと止める(アプリが落ちたときは孫が残りうる)。
// Git Bash の中の子孫も止めるなら opts.gitBash を渡す。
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
  if (process.platform === "win32" && opts.gitBash !== undefined) void findOwnLine();
  return new GroupProcess(child, opts.signal, opts.gitBash);
}

// 以下は run を呼ぶ側(git・gh・ghq・ログインシェル)で共有する補助。

// signal に ms の時間切れを足す。
export function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return signal === undefined ? t : AbortSignal.any([signal, t]);
}

// 0 でない終了コードの文。シグナルで止まったとき(code が -1)はシグナルの名前が分からないので、終了コードのまま書く。
export function exitStatus(code: number): string {
  return `exit status ${code}`;
}

// エラーの name(取り消しの "AbortError"、時間切れの "TimeoutError" など)。Error でも DOMException でもなければ空。
export function errorName(e: unknown): string {
  return e instanceof Error || e instanceof DOMException ? e.name : "";
}
