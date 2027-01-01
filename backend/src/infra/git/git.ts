// git と gh のコマンドを呼ぶ infra。
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import type * as appoutcome from "../../app/outcome/service";
import type * as apptask from "../../app/task/git";
import * as branch from "../../domain/branch/branch";
import { ConflictError, errorText, NotFoundError, quote } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import type * as outcome from "../../domain/outcome/outcome";
import type * as sandbox from "../../domain/sandbox/sandbox";
import { trimSpace } from "../../domain/strings";
import * as task from "../../domain/task/task";
import { code } from "../filestore/files";
import * as proc from "../proc/proc";
import { exitStatus, withTimeout } from "../proc/proc";
import * as outcomeImpl from "./outcome";

export const remote = "origin";
// fetchTimeout は git fetch を待つ上限。ネットワークが詰まってもタスクの作成が終わるようにする。
export const fetchTimeout = 60_000;
// gitDirsTimeout は git の置き場を引く git rev-parse を待つ上限。起動が止まったままにならないようにする。
const gitDirsTimeout = 10_000;
// git が終わったあと、子(ssh など)が受け継いだ出力が閉じられるのを待つ上限(2 秒)は proc の run が持つ。

// gh にデフォルトブランチを聞く関数(テストで差し替える)。
export type GhDefaultBranch = (dir: fspath.Abs, signal?: AbortSignal) => Promise<string>;

// Git は git コマンドで worktree とブランチを扱う。
export class Git implements apptask.Git, appoutcome.Git {
  // gh は origin/HEAD から分からないときのデフォルトブランチの問い合わせ(テストで差し替える)。
  private readonly gh: GhDefaultBranch;

  constructor(gh: GhDefaultBranch = ghDefaultBranch) {
    this.gh = gh;
  }

  async fetch(repoDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    // サブモジュールは取りに行かない(取りに行くと、その中の設定のコマンドが動く)
    const args = ["-C", repoDir.toString(), "fetch", "--no-write-fetch-head", "--no-recurse-submodules", remote];
    const s = withTimeout(signal, fetchTimeout);
    await this.rejectLinkedRefs(repoDir, s);
    await run(args, s);
  }

  // defaultBranch は origin/HEAD を見て、分からなければ gh に聞く。どちらもだめなら NotFoundError を投げる。
  async defaultBranch(repoDir: fspath.Abs, signal?: AbortSignal): Promise<branch.Name> {
    try {
      const out = await run(
        ["-C", repoDir.toString(), "symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`],
        signal,
      );
      return branch.newName(trimPrefix(trimSpace(out), `${remote}/`));
    } catch (e) {
      // 取り消されたら gh に聞かずに、取り消しのエラーで終わる
      if (signal?.aborted) throw signal.reason;
      // git を流さなかった理由は、そのまま届ける
      if (e instanceof ConflictError) throw e;
    }
    let out: string;
    try {
      out = await this.gh(repoDir, signal);
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw new NotFoundError(`default branch of ${repoDir.toString()}: ${errorText(e)}`, { cause: e });
    }
    try {
      return branch.newName(trimSpace(out));
    } catch (e) {
      throw new NotFoundError(`default branch of ${repoDir.toString()}: ${errorText(e)}`, { cause: e });
    }
  }

  // remoteBranches は origin のブランチを名前順で返す(for-each-ref の並び)。
  async remoteBranches(repoDir: fspath.Abs, signal?: AbortSignal): Promise<branch.Name[]> {
    const out = await run(
      ["-C", repoDir.toString(), "for-each-ref", "--format=%(refname)", `refs/remotes/${remote}/`],
      signal,
    );
    const names: branch.Name[] = [];
    for (const line of out.split("\n")) {
      const short = trimPrefix(trimSpace(line), `refs/remotes/${remote}/`);
      if (short === "" || short === "HEAD") continue;
      try {
        names.push(branch.newName(short));
      } catch {
        // ブランチ名として使えないものは飛ばす
      }
    }
    return names;
  }

  // branchExists はローカルか origin にブランチがあるかを返す。
  async branchExists(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<boolean> {
    for (const ref of [`refs/heads/${b.toString()}`, `refs/remotes/${remote}/${b.toString()}`]) {
      if (await showRef(repoDir, ref, signal)) return true;
    }
    return false;
  }

  // addDetachedWorktree は origin/<base> から detached の worktree を作る。
  // リンクがあると次の switchCreate も片付けも断られて残るので、何も作らないうちに断る。
  async addDetachedWorktree(
    repoDir: fspath.Abs,
    path: fspath.Abs,
    base: branch.Name,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.rejectLinkedRefs(repoDir, signal);
    await run(
      ["-C", repoDir.toString(), "worktree", "add", "--detach", path.toString(), `${remote}/${base.toString()}`],
      signal,
    );
  }

  async switchCreate(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
    await this.rejectLinkedRefs(worktree, signal);
    await run(["-C", worktree.toString(), "switch", "-c", b.toString()], signal);
  }

  // undoSwitchCreate は worktree を今のコミットのまま detached にして、b を消す。
  // HEAD が b と同じコミットを指したまま残るので、b を消してもコミットは失わない。
  async undoSwitchCreate(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
    await this.rejectLinkedRefs(worktree, signal);
    const head = await run(["-C", worktree.toString(), "symbolic-ref", "HEAD"], signal);
    const got = trimSpace(head);
    if (got !== `refs/heads/${b.toString()}`) {
      throw new Error(`${worktree.toString()} は ${b.toString()} ではなく ${got} にいるため、取り消せません`);
    }
    await run(["-C", worktree.toString(), "switch", "--detach"], signal);
    await run(["-C", worktree.toString(), "branch", "-D", b.toString()], signal);
  }

  // detach は worktree を origin/<base> の detached に戻す(switchCreate で作ったブランチを外し、消せるようにする)。
  async detach(worktree: fspath.Abs, base: branch.Name, signal?: AbortSignal): Promise<void> {
    await this.rejectLinkedRefs(worktree, signal);
    await run(["-C", worktree.toString(), "switch", "--detach", `${remote}/${base.toString()}`], signal);
  }

  // dirtiness は未コミットの変更と、origin のどこにも無いコミットの数を返す。
  async dirtiness(worktree: fspath.Abs, signal?: AbortSignal): Promise<task.Dirtiness> {
    const uncommitted = await uncommittedFiles(worktree, signal);
    const unpushed = await countUnpushed(worktree, "HEAD", signal);
    const submodules = await hasFilledSubmodule(worktree, signal);
    return new task.Dirtiness({ uncommitted, unpushed, submodules });
  }

  // branchDirtiness は worktree が無いときに、本体の checkout で b のコミットのうち origin のどこにも無いものを数える。
  // 未コミットの変更は worktree と一緒に消えているので無しとする。b が無ければ 0。
  async branchDirtiness(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<task.Dirtiness> {
    if (!(await localBranchExists(repoDir, b, signal))) {
      return new task.Dirtiness({ uncommitted: [] });
    }
    const unpushed = await countUnpushed(repoDir, `refs/heads/${b.toString()}`, signal);
    return new task.Dirtiness({ uncommitted: [], unpushed });
  }

  // countStray は worktree の HEAD のコミットのうち、ローカルのどのブランチにも origin のどこにも無いものを数える。
  countStray(worktree: fspath.Abs, signal?: AbortSignal): Promise<number> {
    return revListCount(worktree, ["HEAD", "--not", "--branches", `--remotes=${remote}`], signal);
  }

  // --force が無いと、git は消す前に中のリポの status を見る(その中の設定のコマンドが動く)。
  async removeWorktree(repoDir: fspath.Abs, path: fspath.Abs, force: boolean, signal?: AbortSignal): Promise<void> {
    await this.rejectLinkedRefs(repoDir, signal);
    const args = ["-C", repoDir.toString(), "worktree", "remove"];
    if (force) args.push("--force");
    await run([...args, path.toString()], signal);
  }

  // pruneWorktrees はディレクトリが無くなった worktree の登録を消す。.git/worktrees の登録だけを変え、本体のファイルとブランチには触れない。
  // 同じリポの、ほかの消えた worktree の登録も一緒に消える。
  async pruneWorktrees(repoDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    await this.rejectLinkedRefs(repoDir, signal);
    await run(["-C", repoDir.toString(), "worktree", "prune"], signal);
  }

  // deleteBranchIfMerged は b が origin/<base> に取り込み済みのときだけ b を消し、消したかを返す。
  // b がすでに無ければ消し済みとして false を返す。
  async deleteBranchIfMerged(
    repoDir: fspath.Abs,
    b: branch.Name,
    base: branch.Name,
    signal?: AbortSignal,
  ): Promise<boolean> {
    await this.rejectLinkedRefs(repoDir, signal);
    if (b.equals(base)) return false;
    if (!(await localBranchExists(repoDir, b, signal))) return false;
    // タグなど同名の ref と取り違えないよう、完全な ref 名で比べる
    try {
      await run(
        [
          "-C",
          repoDir.toString(),
          "merge-base",
          "--is-ancestor",
          `refs/heads/${b.toString()}`,
          `refs/remotes/${remote}/${base.toString()}`,
        ],
        signal,
      );
    } catch (e) {
      if (exitCode(e) === 1) return false;
      throw e;
    }
    await run(["-C", repoDir.toString(), "branch", "-D", b.toString()], signal);
    return true;
  }

  // deleteBranch は取り込み済みかを見ずに b を消す。b がすでに無ければ何もしない。
  async deleteBranch(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
    await this.rejectLinkedRefs(repoDir, signal);
    if (!(await localBranchExists(repoDir, b, signal))) return;
    await run(["-C", repoDir.toString(), "branch", "-D", b.toString()], signal);
  }

  // gitDirs は worktree の git の置き場と、本体と共通の置き場を絶対パスで返す。
  // 失敗は、起動できない理由を画面に出せるよう ConflictError で包む。理由は git の標準エラーだけにし、
  // 流したコマンドと worktree のパスは載せない(全文はログに出す)。取り消しは signal.reason をそのまま投げる。
  async gitDirs(worktree: fspath.Abs, signal?: AbortSignal): Promise<sandbox.GitDirs> {
    const args = ["-C", worktree.toString(), "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"];
    let r: proc.RunResult;
    try {
      r = await execGit({}, args, withTimeout(signal, gitDirsTimeout));
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (e instanceof ConflictError) throw e;
      console.error("git の置き場を引けません", { args, err: errorText(e) });
      throw new ConflictError(`git ディレクトリを取得できません: ${errorText(e)}`, { cause: e });
    }
    const [gitDir, commonDir] = r.stdout.split("\n").map(trimSpace);
    if (r.code !== 0 || gitDir === undefined || commonDir === undefined) {
      console.error("git の置き場を引けません", { args, code: r.code, stdout: r.stdout, stderr: r.stderr });
      const reason = r.code !== 0 ? trimSpace(r.stderr) : "git rev-parse の出力が足りません";
      throw new ConflictError(`git ディレクトリを取得できません: ${reason}`);
    }
    return { gitDir: fspath.newAbs(gitDir), commonDir: fspath.newAbs(commonDir) };
  }

  // rejectLinkedRefs は、参照とその記録を置く所にリンクがあれば投げる。git はリンクの先にも書き、消すときは先の記録も消す。dir は本体か worktree。
  // 見てから git を流すまでに置かれたリンクは防げない。
  private async rejectLinkedRefs(dir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    const { gitDir, commonDir } = await this.gitDirs(dir, signal);
    const places = [commonDir.join("logs"), commonDir.join("refs"), commonDir.join("packed-refs"), gitDir.join("logs")];
    for (const p of new Set(places.map((place) => place.toString()))) {
      if (await hasLink(p, signal))
        throw new ConflictError(`${rewritten}(logs、refs、packed-refs のどれかがリンクか、中にリンクがあります)`);
    }
  }

  // 以下、本体は outcome.ts にある。

  changes(worktree: fspath.Abs, b: branch.Name, base: branch.Name, signal?: AbortSignal): Promise<outcome.Changes> {
    return outcomeImpl.changes(worktree, b, base, signal);
  }
}

async function ghDefaultBranch(dir: fspath.Abs, signal?: AbortSignal): Promise<string> {
  let r: proc.RunResult;
  try {
    r = await proc.run("gh", ["repo", "view", "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"], {
      cwd: dir.toString(),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error(`gh repo view: ${errorText(e)}: `, { cause: e });
  }
  if (r.code !== 0) {
    throw new Error(`gh repo view: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`);
  }
  return r.stdout;
}

// git が 0 以外で終わったこと。exitCode は終了コード。
class ExitError extends Error {
  readonly exitCode: number;

  constructor(msg: string, exitCode: number) {
    super(msg);
    this.name = "ExitError";
    this.exitCode = exitCode;
  }
}

// e が git の 0 以外の終わりなら終了コードを、それ以外(起動の失敗や取り消し)なら -1 を返す。
export function exitCode(e: unknown): number {
  return e instanceof ExitError ? e.exitCode : -1;
}

// run は git を実行して標準出力をそのまま返す。0 以外で終わったら ExitError を投げる(テストからも使う)。
export function run(args: readonly string[], signal?: AbortSignal): Promise<string> {
  return runEnv({}, args, signal);
}

// runEnv は run に、このプロセスの環境変数へ足すものを渡せるようにしたもの。
// 投げる文は「git <引数>: <理由>: <標準エラー>」。取り消されたときは signal.reason をそのまま投げる。
export async function runEnv(
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<string> {
  let r: proc.RunResult;
  try {
    r = await execGit(env, args, signal);
  } catch (e) {
    if (signal?.aborted || e instanceof ConflictError) throw e;
    throw new Error(`git ${args.join(" ")}: ${errorText(e)}: `, { cause: e });
  }
  if (r.code !== 0) {
    throw new ExitError(`git ${args.join(" ")}: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`, r.code);
  }
  return r.stdout;
}

// execGit は git を実行して、標準出力、標準エラー、終了コードをそのまま返す。
// 子が出力を持ったまま残っても、proc の run が 2 秒で待つのをやめて成功として返す。
async function execGit(
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<proc.RunResult> {
  // 本体の .git に commondir があると、git は別の置き場の設定を読む。worktree の .git はファイルなので当たらない
  const dir = args.includes("-C") ? args[args.indexOf("-C") + 1] : undefined;
  if (dir !== undefined && (await lstatIfAny(path.join(dir, ".git", "commondir")))) {
    throw new ConflictError(`${rewritten}(commondir があります)`);
  }
  return proc.run("git", args, { env, signal });
}

const rewritten = "リポジトリの本体の .git が書き換えられています";

// lstatIfAny は p が無ければ undefined を返す。確かめられなければ投げる(文にパスを載せない)。
async function lstatIfAny(p: string) {
  try {
    return await lstat(p);
  } catch (e) {
    if (code(e) === "ENOENT" || code(e) === "ENOTDIR") return undefined;
    return unreadable(e);
  }
}

// unreadable は置き場を確かめられないことを投げる。
function unreadable(e: unknown): never {
  throw new ConflictError("リポジトリの本体の .git を確かめられません", { cause: e });
}

// hasLink は p 自身か、その下にリンクがあるかを返す。リンクはたどらない。
async function hasLink(p: string, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  const st = await lstatIfAny(p);
  if (!st?.isDirectory()) return st?.isSymbolicLink() ?? false;
  // 並んで動く git が空のフォルダを消すことがあるので、無くなっていれば空とみなす
  const entries = await readdir(p).catch((e: unknown) => (code(e) === "ENOENT" ? [] : unreadable(e)));
  for (const entry of entries) {
    if (await hasLink(path.join(p, entry), signal)) return true;
  }
  return false;
}

function trimPrefix(s: string, prefix: string): string {
  return s.startsWith(prefix) ? s.slice(prefix.length) : s;
}

// showRef は ref があるかを返す。無ければ(終了コード 1)false、それ以外の失敗は投げる。
async function showRef(repoDir: fspath.Abs, ref: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await run(["-C", repoDir.toString(), "show-ref", "--verify", "--quiet", ref], signal);
    return true;
  } catch (e) {
    if (exitCode(e) === 1) return false;
    throw e;
  }
}

// uncommittedFiles は worktree の未コミットの変更を、git status --porcelain の行で返す。
// エージェントの git add や commit とぶつからないよう、index のロックを取らせない(取ると index の更新時刻を書き直す)。
// 未追跡のファイルは、利用者の設定(status.showUntrackedFiles)で隠していても出す(変更が無いと見なして消さないため)。
// サブモジュールの中は見ない(見ると、その中の設定のコマンドが動く)。指すコミットの変化は出る。
export async function uncommittedFiles(worktree: fspath.Abs, signal?: AbortSignal): Promise<string[]> {
  const args = [
    "--no-optional-locks",
    "-C",
    worktree.toString(),
    "status",
    "--porcelain",
    "--untracked-files=normal",
    "--ignore-submodules=dirty",
  ];
  const status = await run(args, signal);
  return status.split("\n").filter((line) => line !== "");
}

// hasFilledSubmodule は中身のあるサブモジュールがあるかを、フォルダの一覧だけで見る。分からなければ true(注意を出す側)。
async function hasFilledSubmodule(worktree: fspath.Abs, signal?: AbortSignal): Promise<boolean> {
  try {
    const index = await run(["-C", worktree.toString(), "ls-files", "--stage", "-z"], signal);
    for (const entry of index.split("\0")) {
      if (!entry.startsWith("160000 ")) continue;
      const names = await readdir(worktree.join(entry.slice(entry.indexOf("\t") + 1)).toString()).catch(
        (e: unknown) => {
          if (code(e) === "ENOENT") return [];
          throw e;
        },
      );
      if (names.length > 0) return true;
    }
    return false;
  } catch {
    if (signal?.aborted) throw signal.reason;
    return true;
  }
}

// countUnpushed は rev のコミットのうち、origin のどこにも無いものを数える。
function countUnpushed(dir: fspath.Abs, rev: string, signal?: AbortSignal): Promise<number> {
  return revListCount(dir, [rev, "--not", `--remotes=${remote}`], signal);
}

// revListCount は revs が指すコミットを数える。
export async function revListCount(dir: fspath.Abs, revs: readonly string[], signal?: AbortSignal): Promise<number> {
  const count = await run(["-C", dir.toString(), "rev-list", "--count", ...revs], signal);
  const s = trimSpace(count);
  // 符号と数字だけを受け付ける
  if (!/^[+-]?[0-9]+$/.test(s)) {
    throw new Error(
      `git rev-list --count: unexpected output ${quote(count)}: strconv.Atoi: parsing ${quote(s)}: invalid syntax`,
    );
  }
  return Number.parseInt(s, 10);
}

// localBranchExists はローカルにブランチがあるかを返す(origin は見ない)。
function localBranchExists(repoDir: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<boolean> {
  return showRef(repoDir, `refs/heads/${b.toString()}`, signal);
}
