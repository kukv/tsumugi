// 外のコマンド(git・gh・ghq・ログインシェル)を起動する(Go の os/exec に当たる)。infra はこれだけを通してコマンドを流す。
import { spawn } from "node:child_process";
import { quote } from "../../domain/errors";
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
export function run(cmd: string, args: readonly string[], opts: RunOptions = {}): Promise<RunResult> {
  const { signal } = opts;
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: mergeEnv(opts.env ?? {}),
      shell: false,
      windowsHide: true,
      stdio: [opts.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    child.stdout?.on("data", (b: Buffer) => out.push(b));
    child.stderr?.on("data", (b: Buffer) => errOut.push(b));

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (f: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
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
    // exit のあとに来る。取り消して止めたときは exit で投げ終えている
    child.on("close", () => finish(() => resolve(result())));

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
