// 外のコマンド(git・gh・ghq・ログインシェル)を起動する(Go の os/exec に当たる)。infra はこれだけを通してコマンドを流す。
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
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
function mergeEnv(extra: Readonly<Record<string, string>>): Record<string, string> {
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

// Windows で cmd の実行ファイルを PATH(env のもの)から探し、絶対パスを返す(Go の exec.LookPath に当たる)。
// 探すのは .exe だけで、.cmd と .bat は起動しない。作業ディレクトリは探さない(Go の ErrDot と同じく、
// 利用者のリポの中に置かれた gh.exe などを起動しないため)。PATH の相対のディレクトリも見ない。
// cmd に区切り(\ / :)があれば、探さずにそのまま使う。拡張子があれば .exe を足さない。
// 調べられない項目(ファイルを指す、権限が無い、名前に使えない文字があるなど)は、Go と同じく飛ばして次を見る。
function lookPath(cmd: string, env: Readonly<Record<string, string>>): string {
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
