// 置き場所の下をたどってリポジトリを探す infra(Go の internal/infra/reposcan に当たる)。
import type { Stats } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type * as appworkspace from "../../app/workspace/service";
import * as fspath from "../../domain/fspath/fspath";
import * as repo from "../../domain/repo/repo";
import { compare, equalFold, toLower, trimSpace } from "../../domain/strings";
import * as proc from "../proc/proc";
import { exitStatus, message } from "../proc/proc";

// maxDepth は置き場所から何階層下のフォルダまでをリポジトリとして見るか。
// ghq の <host>/<owner>/<name> が 3 階層なので、それより 1 つ深くまで見る。
const maxDepth = 4;

// git が 0 以外で終わったこと(Go の *exec.ExitError を包んだエラー)。
class ExitError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ExitError";
  }
}

// Scanner は置き場所の下の、`.git` がディレクトリのフォルダをリポジトリとして探す。
export class Scanner implements appworkspace.RepoScanner {
  // scan は roots の下のリポジトリを、roots の順、その中は相対パスの順に返す。
  // skip(ワークスペースの置き場所)の下には入らない。dir は実パスで、同じ実パスは 1 回だけ返す。
  async scan(roots: readonly fspath.Abs[], skip: fspath.Abs, signal?: AbortSignal): Promise<repo.Candidate[]> {
    // まだ無いなどで解決できない skip は、そのまま比べる
    let skipDir = skip.toString();
    if (skipDir !== "") {
      try {
        skipDir = await realpath(skipDir);
      } catch {
        // そのまま比べる
      }
    }
    const found: repo.Candidate[] = [];
    const seen = new Set<string>();
    for (const root of roots) {
      await walk(root, skipDir, signal, async (p) => {
        const key = toLower(p);
        if (seen.has(key)) return;
        seen.add(key);
        const dir = fspath.newAbs(p);
        let ok: boolean;
        try {
          ok = await hasOrigin(dir, signal);
        } catch (e) {
          // git が失敗で終わった(.git/config が壊れているなど)ものは、その 1 件だけ飛ばす
          if (e instanceof ExitError) {
            console.warn("リポジトリを読めないため飛ばします", { dir: dir.toString(), error: e.message });
            return;
          }
          throw e;
        }
        found.push(repo.judge(dir, ok));
      });
    }
    return found;
  }

  // count は置き場所のフォルダがあるかと、その下のリポジトリの数(選べないものも含む)を返す。
  // Go は失敗したときも exists を返すが、TS では投げるので exists は返さない(Go の呼び出し側も使わない)。
  async count(root: fspath.Abs, signal?: AbortSignal): Promise<{ exists: boolean; repos: number }> {
    let repos = 0;
    const exists = await walk(root, "", signal, async () => {
      repos++;
    });
    return { exists, repos };
  }
}

// Go の errors.Is(err, fs.ErrNotExist)。
function notExist(e: unknown): boolean {
  return (e as { code?: unknown } | undefined)?.code === "ENOENT";
}

function cantRead(e: unknown): Error {
  return new Error(`置き場所を読めません: ${message(e)}`, { cause: e });
}

// walk は root の下のリポジトリの実パスを、相対パスの順に visit に渡す(Go の filepath.WalkDir と同じ順と飛ばし方)。
// root のフォルダが無ければ何もせず false を返す。
async function walk(
  root: fspath.Abs,
  skip: string,
  signal: AbortSignal | undefined,
  visit: (p: string) => Promise<void>,
): Promise<boolean> {
  let top: string;
  try {
    top = await realpath(root.toString());
  } catch (e) {
    if (notExist(e)) return false;
    throw cantRead(e);
  }
  let isDir: boolean;
  try {
    isDir = (await stat(top)).isDirectory();
  } catch (e) {
    throw cantRead(e);
  }
  if (!isDir) return false;

  // dir の中を見る。.git があるか深さの上限なら、それより下には入らない
  const visitDir = async (dir: string, depth: number): Promise<void> => {
    if (signal?.aborted) throw signal.reason;
    const git = await statOrUndefined(path.join(dir, ".git"));
    if (git !== undefined) {
      // `.git` がファイルのフォルダ(worktree など)は出さない。どちらもそれ以上入らない
      if (git.isDirectory()) await visit(dir);
      return;
    }
    if (depth === maxDepth) return;
    let entries: string[];
    try {
      // Go の os.ReadDir と同じく名前の順にする。シンボリックリンクはたどらない
      entries = (await readdir(dir, { withFileTypes: true }))
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort(compare);
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      // 途中の読めないフォルダ(権限が無いなど)は飛ばして、残りを探す
      if (dir !== top) return;
      throw cantRead(e);
    }
    for (const name of entries) {
      if (signal?.aborted) throw signal.reason;
      const child = path.join(dir, name);
      if (name.startsWith(".") || equalFold(child, skip)) continue;
      await visitDir(child, depth + 1);
    }
  };
  await visitDir(top, 0);
  return true;
}

// Go の os.Stat が成功したときだけ結果を返す。無いときも、権限が無いなどで調べられないときも undefined。
async function statOrUndefined(p: string): Promise<Stats | undefined> {
  try {
    return await stat(p);
  } catch {
    return undefined;
  }
}

// hasOrigin は dir のリポジトリに origin の URL があるかを返す。
// --git-dir を指定して、.git が壊れていても親のリポジトリを探しに行かないようにする。
// git が 0 と 1 以外で終わったら ExitError を投げる。取り消されたときは signal.reason で投げる。
async function hasOrigin(dir: fspath.Abs, signal?: AbortSignal): Promise<boolean> {
  const gitDir = dir.join(".git").toString();
  const args = ["--git-dir", gitDir, "config", "--get", "remote.origin.url"];
  const what = `git --git-dir ${gitDir} config --get remote.origin.url`;
  let r: proc.RunResult;
  try {
    r = await proc.run("git", args, { signal });
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw new Error(`${what}: ${message(e)}: `, { cause: e });
  }
  if (signal?.aborted) throw signal.reason;
  // 終了コード 1 は設定が無い
  if (r.code === 1) return false;
  if (r.code !== 0) throw new ExitError(`${what}: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`);
  return trimSpace(r.stdout) !== "";
}
