// ログインシェルの環境変数を取り込む infra(Go の internal/infra/shellenv に当たる)。
// Finder や Dock から開いた .app は、シェルの PATH を引き継がないため。
// Windows のアプリは利用者の環境変数をそのまま引き継ぐので、取り込むものが無い(importEnv は何もしない)。
import { trimSpace } from "../../domain/strings";
import * as proc from "../proc/proc";
import { exitStatus, message, withTimeout } from "../proc/proc";

const marker = "__TSUMUGI_ENV__";

// ログインシェルを待つ上限。
const loginShellTimeout = 5_000;

// skipKeys はログインシェル側の作業状態で、アプリには持ち込まない。
const skipKeys: ReadonlySet<string> = new Set(["PWD", "OLDPWD", "SHLVL", "_"]);

// loginShellEnv は shell をログイン・対話シェルで起動し、その環境変数("K=V")を返す。
// 時間切れは「timed out」の文で投げる。取り消し(時間切れでないもの)は包まずに signal.reason で投げる。
export async function loginShellEnv(shell: string, signal?: AbortSignal): Promise<string[]> {
  const ctx = withTimeout(signal, loginShellTimeout);
  let r: proc.RunResult;
  try {
    r = await proc.run(shell, ["-l", "-i", "-c", `printf '${marker}'; env -0`], { signal: ctx });
  } catch (e) {
    if (ctx.aborted) {
      if (nameOf(ctx.reason) !== "TimeoutError") throw e;
      throw new Error(`login shell ${shell}: timed out after ${loginShellTimeout / 1000}s`, { cause: e });
    }
    throw new Error(`login shell ${shell}: ${message(e)}: `, { cause: e });
  }
  if (r.code !== 0) {
    throw new Error(`login shell ${shell}: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`);
  }
  const at = r.stdout.indexOf(marker);
  if (at < 0) throw new Error(`login shell ${shell}: marker not found in output`);
  return r.stdout
    .slice(at + marker.length)
    .split("\0")
    .filter((entry) => entry.indexOf("=") > 0);
}

function nameOf(e: unknown): string {
  return e instanceof Error || e instanceof DOMException ? e.name : "";
}

// importEnv は $SHELL(空なら /bin/zsh)の環境変数を、このプロセスの環境変数に取り込む(Go の Import)。
// 失敗したときや、結果に PATH が無いときは、ログに残して何もしない。Windows では何もしない。
export async function importEnv(signal?: AbortSignal): Promise<void> {
  if (process.platform === "win32") return;
  const shell = process.env["SHELL"] || "/bin/zsh";
  let env: string[];
  try {
    env = await loginShellEnv(shell, signal);
  } catch (e) {
    console.warn("ログインシェルの環境変数を取り込めません", { shell, err: message(e) });
    return;
  }
  const hasPath = env.some((kv) => kv.startsWith("PATH=") && kv.length > "PATH=".length);
  if (!hasPath) {
    console.warn("ログインシェルの環境変数に PATH が無いので取り込みません", { shell });
    return;
  }
  for (const kv of env) {
    const eq = kv.indexOf("=");
    const k = kv.slice(0, eq);
    if (skipKeys.has(k)) continue;
    process.env[k] = kv.slice(eq + 1);
  }
}
