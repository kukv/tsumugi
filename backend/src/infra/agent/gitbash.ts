// Windows で CLI に使わせる Git Bash を探す。
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { ConflictError } from "../../domain/errors";
import { equalFold } from "../../domain/strings";
import { lookPath } from "../proc/proc";

// claude に使わせる Git Bash の場所を渡す環境変数。
export const gitBashEnv = "CLAUDE_CODE_GIT_BASH_PATH";
const errNoGitBash =
  "Git Bash が見つからないため、エージェントを起動できません。Git for Windows をインストールするか、環境変数 CLAUDE_CODE_GIT_BASH_PATH に bash.exe のパスを設定して、tsumugi を再起動してください。Scoop で入れた Git なら、パスは %USERPROFILE%\\scoop\\apps\\git\\current\\bin\\bash.exe です。";

// Git for Windows の既定の入れ先の bash.exe。
const defaultGitBash = [
  String.raw`C:\Program Files\Git\bin\bash.exe`,
  String.raw`C:\Program Files (x86)\Git\bin\bash.exe`,
];

// gitBash はこのマシンの Git Bash(bash.exe)の場所。見つからなければ ConflictError。
export function gitBash(): string {
  return findGitBash((k) => process.env[k] ?? "", lookPathReal, isFile);
}

// findGitBash は Claude Code と同じ順で Git Bash を探す: 環境変数 CLAUDE_CODE_GIT_BASH_PATH(名前が bash か sh で、ファイルがあるときだけ)
// → 既定の入れ先の 2 か所 → PATH の git のある Git の bin\bash.exe(git の場所から親へ 3 段まで上る。node_modules と .venv の下の git は使わない)。
// lookPath はリンクを解いた実体の場所を返し、見つからなければ投げる。見つからなければ ConflictError。
// パスは Windows の形として扱う(path.win32)。
// Scoop の shim(PATH の git.exe の隣の git.shim に書かれた本体の場所)はたどらない。Claude Code と同じ探し方のままにする(利用者の判断)。
export function findGitBash(
  getenv: (name: string) => string,
  lookPathFn: (name: string) => string,
  exists: (p: string) => boolean,
): string {
  const p = getenv(gitBashEnv);
  if (p !== "" && isShellName(path.win32.basename(p)) && exists(p)) return p;
  for (const d of defaultGitBash) {
    if (exists(d)) return d;
  }
  let git = "";
  try {
    git = lookPathFn("git");
  } catch {
    // git も無い
  }
  if (git !== "" && !underToolDir(git)) {
    let dir = path.win32.dirname(git);
    // git のあるフォルダと、その親を 3 段まで
    for (let i = 0; i < 4; i++) {
      const bash = path.win32.join(dir, "bin", "bash.exe");
      if (exists(bash)) return bash;
      dir = path.win32.dirname(dir);
    }
  }
  throw new ConflictError(errNoGitBash);
}

function isShellName(name: string): boolean {
  return ["bash.exe", "sh.exe", "bash", "sh"].some((n) => equalFold(n, name));
}

// underToolDir は p が node_modules か .venv の下にあるか。そこの git は Git for Windows ではないので使わない。
function underToolDir(p: string): boolean {
  return p.split(/[\\/]/).some((e) => equalFold(e, "node_modules") || equalFold(e, ".venv"));
}

// lookPathReal は PATH から name を探し、リンクを解いた実体の場所を返す(解けなければ見つけた場所のまま)。
function lookPathReal(name: string): string {
  const p = lookPath(name);
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function isFile(p: string): boolean {
  try {
    return !statSync(p).isDirectory();
  } catch {
    return false;
  }
}
