// ログインシェルの環境変数を取り込む infra。
// Finder や Dock から開いた .app は、シェルの PATH を引き継がないため。
// Windows のアプリは利用者の環境変数をそのまま引き継ぐので、取り込むものが無い(importEnv は何もしない)。
import { existsSync } from "node:fs";
import { errorText } from "../../domain/errors";
import { trimSpace } from "../../domain/strings";
import * as proc from "../proc/proc";
import { errorName, exitStatus, withTimeout } from "../proc/proc";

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
      if (errorName(ctx.reason) !== "TimeoutError") throw e;
      throw new Error(`login shell ${shell}: timed out after ${loginShellTimeout / 1000}s`, { cause: e });
    }
    throw new Error(`login shell ${shell}: ${errorText(e)}: `, { cause: e });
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

// $SHELL が空のときのシェル。Linux には zsh が無いことがある(bash も無ければ sh)。
function defaultShell(): string {
  if (process.platform !== "linux") return "/bin/zsh";
  return existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
}

// missingTools は PATH に無い git と gh を知らせる文を返す。揃っていれば空。importEnv のあとで呼ぶ。
// 動かして確かめはしない(macOS の git の身代わりは、動かすとインストールの窓を出す)。ログインしてあるかも見ない。
export function missingTools(look: (cmd: string) => string = proc.lookPath): string[] {
  const tools = [
    ["git", "Git（git）が見つかりません。インストールと PATH を確認してください。"],
    ["gh", "GitHub CLI（gh）が見つかりません。PR の状態を確認できません。インストールと PATH を確認してください。"],
  ] as const;
  return tools.flatMap(([cmd, warning]) => {
    try {
      look(cmd);
      return [];
    } catch {
      return [warning];
    }
  });
}

// importEnv は $SHELL(空なら defaultShell)の環境変数を、このプロセスの環境変数に取り込む。
// 失敗したときや、結果に PATH が無いときは、ログに残して何もしない。Windows では何もしない。
export async function importEnv(signal?: AbortSignal): Promise<void> {
  if (process.platform === "win32") return;
  const shell = process.env["SHELL"] || defaultShell();
  let env: string[];
  try {
    env = await loginShellEnv(shell, signal);
  } catch (e) {
    console.warn("ログインシェルの環境変数を取り込めません", { shell, err: errorText(e) });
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
