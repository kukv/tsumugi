// git と gh のコマンドを呼ぶ infra。
import { readdir } from "node:fs/promises";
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
import * as proc from "../proc/proc";
import { exitStatus, withTimeout } from "../proc/proc";
import * as outcomeImpl from "./outcome";

export const remote = "origin";
// fetchTimeout は git fetch を待つ上限。ネットワークが詰まってもタスクの作成が終わるようにする。
const fetchTimeout = 60_000;
// gitDirsTimeout は git の置き場を引く git rev-parse を待つ上限。起動が止まったままにならないようにする。
const gitDirsTimeout = 10_000;
// noReplace は refs/replace を無効にする。base の object を別の中身に差し替えられないようにする。
const noReplace: Readonly<Record<string, string>> = { GIT_NO_REPLACE_OBJECTS: "1" };
// verifyEnv は object の確かめを言語によらず読めるようにする(LC_ALL=C)。refs/replace も無効にする。
const verifyEnv: Readonly<Record<string, string>> = { ...noReplace, LC_ALL: "C" };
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

  // fetch は追跡ブランチを更新する。FETCH_HEAD は書かない(--no-write-fetch-head)。
  // worktree の外で走るあとの git に、FETCH_HEAD をリンクに差し替えて外へ書かせる穴を 1 つ減らす。
  async fetch(repoDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
    await run(["-C", repoDir.toString(), "fetch", "--no-write-fetch-head", remote], withTimeout(signal, fetchTimeout));
  }

  // defaultBranch は origin に直に聞いて(ls-remote --symref HEAD)デフォルトブランチを返す。
  // ローカルの origin/HEAD は改ざんされうるので見ない。symref が取れなければ gh に聞く。どちらもだめなら NotFoundError。
  async defaultBranch(repoDir: fspath.Abs, signal?: AbortSignal): Promise<branch.Name> {
    try {
      const out = await run(["-C", repoDir.toString(), "ls-remote", "--symref", remote, "HEAD"], signal);
      const name = symrefBranch(out);
      if (name !== undefined) return branch.newName(name);
    } catch {
      // 取り消されたら gh に聞かずに、取り消しのエラーで終わる
      if (signal?.aborted) throw signal.reason;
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

  // addDetachedWorktree は base の先端から detached の worktree を作る。
  // 元にするコミットは、エージェントが書き換えられるローカルの追跡 ref(refs/remotes/origin/*)からでなく、
  // origin に直に聞いた SHA にする(重い 2)。改ざんされた base を worktree に展開させない。
  // 手順: ①ls-remote で権威ある SHA を取る ②その SHA の objects を取り寄せ追跡ブランチも更新する
  // ③展開する object のハッシュを確かめ直す ④SHA から worktree を作る。
  // 確かめは作る前に流す。差し替えられた tree・commit では worktree add 自体が中途半端に失敗するので、
  // 展開する前に止めれば、改ざんされた中身は worktree に一度も書かれない。
  // force push などで SHA が手元に来ていないときも、確かめが bad object で落ちる。
  async addDetachedWorktree(
    repoDir: fspath.Abs,
    path: fspath.Abs,
    base: branch.Name,
    signal?: AbortSignal,
  ): Promise<void> {
    const sha = await remoteCommit(repoDir, base, signal);
    await run(["-C", repoDir.toString(), "fetch", "--no-write-fetch-head", remote, base.toString()], signal);
    await verifyBaseObjects(repoDir, sha, signal);
    await runEnv(noReplace, ["-C", repoDir.toString(), "worktree", "add", "--detach", path.toString(), sha], signal);
  }

  async switchCreate(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
    await run(["-C", worktree.toString(), "switch", "-c", b.toString()], signal);
  }

  // undoSwitchCreate は worktree を今のコミットのまま detached にして、b を消す。
  // HEAD が b と同じコミットを指したまま残るので、b を消してもコミットは失わない。
  async undoSwitchCreate(worktree: fspath.Abs, b: branch.Name, signal?: AbortSignal): Promise<void> {
    const head = await run(["-C", worktree.toString(), "symbolic-ref", "HEAD"], signal);
    const got = trimSpace(head);
    if (got !== `refs/heads/${b.toString()}`) {
      throw new Error(`${worktree.toString()} は ${b.toString()} ではなく ${got} にいるため、取り消せません`);
    }
    await run(["-C", worktree.toString(), "switch", "--detach"], signal);
    await run(["-C", worktree.toString(), "branch", "-D", b.toString()], signal);
  }

  // detach は worktree を origin/<base> の detached に戻す(switchCreate で作ったブランチを外し、消せるようにする)。
  // git にサブモジュールの中を見させない(--quiet は、切り替えのあとの変更の一覧を出させないため)。
  // 見ると、中のリポの設定の命令がサンドボックスの外で動く(uncommittedFiles と同じ)。
  async detach(worktree: fspath.Abs, base: branch.Name, signal?: AbortSignal): Promise<void> {
    await run(
      [
        "-C",
        worktree.toString(),
        "switch",
        "--quiet",
        "--no-recurse-submodules",
        "--detach",
        `${remote}/${base.toString()}`,
      ],
      signal,
    );
  }

  // dirtiness は未コミットの変更と、origin のどこにも無いコミットの数を返す。
  // 中身のあるサブモジュールは、中を確かめられないので(uncommittedFiles を参照)、変更があるかもしれないものとして未コミットの変更に足す。
  // 足さないと、中だけの変更が、worktree を消すときに警告なしに消える。
  async dirtiness(worktree: fspath.Abs, signal?: AbortSignal): Promise<task.Dirtiness> {
    const submodules = await filledSubmodules(worktree, signal);
    const uncommitted = [
      ...(await uncommittedFiles(worktree, signal)),
      ...submodules.map((p) => `${p}: サブモジュールの中は確かめていません`),
    ];
    const unpushed = await countUnpushed(worktree, "HEAD", signal);
    return new task.Dirtiness({ uncommitted, unpushed });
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

  async removeWorktree(repoDir: fspath.Abs, path: fspath.Abs, force: boolean, signal?: AbortSignal): Promise<void> {
    const args = ["-C", repoDir.toString(), "worktree", "remove"];
    if (force) args.push("--force");
    await run([...args, path.toString()], signal);
  }

  // pruneWorktrees はディレクトリが無くなった worktree の登録を消す。.git/worktrees の登録だけを変え、本体のファイルとブランチには触れない。
  // 同じリポの、ほかの消えた worktree の登録も一緒に消える。
  async pruneWorktrees(repoDir: fspath.Abs, signal?: AbortSignal): Promise<void> {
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
    if (signal?.aborted) throw e;
    throw new Error(`git ${args.join(" ")}: ${errorText(e)}: `, { cause: e });
  }
  if (r.code !== 0) {
    throw new ExitError(`git ${args.join(" ")}: ${exitStatus(r.code)}: ${trimSpace(r.stderr)}`, r.code);
  }
  return r.stdout;
}

// execGit は git を実行して、標準出力、標準エラー、終了コードをそのまま返す。
// 子が出力を持ったまま残っても、proc の run が 2 秒で待つのをやめて成功として返す。
function execGit(
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<proc.RunResult> {
  return proc.run("git", args, { env, signal });
}

function trimPrefix(s: string, prefix: string): string {
  return s.startsWith(prefix) ? s.slice(prefix.length) : s;
}

// symrefBranch は ls-remote --symref HEAD の出力から、HEAD の指すブランチ名を取る。
// 出力は "ref: refs/heads/<name>\tHEAD" の行(detached なら無い)。無ければ undefined。
function symrefBranch(out: string): string | undefined {
  const head = "refs/heads/";
  for (const line of out.split("\n")) {
    if (!line.startsWith("ref: ")) continue;
    const ref = line.slice("ref: ".length).split("\t")[0] ?? "";
    if (ref.startsWith(head)) return ref.slice(head.length);
  }
  return undefined;
}

// remoteCommit は origin に直に聞いて base の先端コミットの SHA を返す。
// ローカルの追跡 ref は改ざんされうるので使わない。origin に base が無ければ ConflictError。
async function remoteCommit(repoDir: fspath.Abs, base: branch.Name, signal?: AbortSignal): Promise<string> {
  const out = await run(["-C", repoDir.toString(), "ls-remote", remote, `refs/heads/${base.toString()}`], signal);
  // 出力は "<SHA>\t<ref>" の行。先頭の行の SHA を取る。
  const sha = (trimSpace(out).split("\n")[0] ?? "").split("\t")[0] ?? "";
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(sha)) {
    throw new ConflictError(`${base.toString()} が origin に見つかりません`);
  }
  return sha;
}

// verifyBaseObjects は sha のコミットと、その木・ファイルの object を、ハッシュを確かめ直して読む。
// 別の中身に差し替えられていれば(loose の差し替え)、rev-list が error:/fatal: を出す。
// rev-list --verify-objects は、名指しした object は確かめるが、たどる途中で読んだ tree は確かめ直さない。
// そこで、コミットと root tree と全ての subtree の ID を名指しで渡す(blob は名指しのコミットから列挙されて確かめられる)。
// tree の ID は ls-tree -r -d で出す(-d で tree だけ、submodule の commit は出ない)。tree が多くても渡せるよう --stdin で渡す。
// 終了コードと、error:/fatal: で始まる標準エラーの行の両方で見る(食い違いで終了コードが 0 のまま終わることがある)。
// 普段の warning: では落とさない。LC_ALL=C で文言が言語の設定で変わらないようにする。
// force push などで sha が手元に無いときも bad object で落ちる。全文はログに出し、画面には載せない。
async function verifyBaseObjects(repoDir: fspath.Abs, sha: string, signal?: AbortSignal): Promise<void> {
  const listed = await execGit(verifyEnv, ["-C", repoDir.toString(), "ls-tree", "-r", "-d", sha], signal);
  // ls-tree の行は "<mode> tree <oid>\t<path>"。oid を取り出す。
  const treeIds = listed.stdout
    .split("\n")
    .map((line) => line.split("\t")[0]?.split(" ")[2] ?? "")
    .filter((id) => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(id));
  const stdin = [sha, `${sha}^{tree}`, ...treeIds].join("\n") + "\n";
  const args = ["-C", repoDir.toString(), "rev-list", "--verify-objects", "--no-walk", "--stdin"];
  const r = await proc.run("git", args, { env: verifyEnv, signal, stdin });
  const bad = r.stderr.split("\n").some((l) => l.startsWith("error:") || l.startsWith("fatal:"));
  if (r.code !== 0 || bad) {
    console.error("元にするコミットの object を確かめられません", { sha, code: r.code, stderr: r.stderr });
    throw new ConflictError("元にするコミットの内容を確かめられません");
  }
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
// サブモジュールの中の変更は見ない(指すコミットの変更は出す)。見ると、git が中のリポの設定(core.fsmonitor や filter)の命令を、
// サンドボックスの外で動かす。worktree の .gitmodules に上書きされないよう、設定ではなく引数で渡す。
export async function uncommittedFiles(worktree: fspath.Abs, signal?: AbortSignal): Promise<string[]> {
  const status = await run(
    ["--no-optional-locks", "-C", worktree.toString(), "status", "--porcelain", "--ignore-submodules=dirty"],
    signal,
  );
  return status.split("\n").filter((line) => line !== "");
}

// filledSubmodules は、サブモジュールのうちフォルダに中身のあるもののパスを返す。取っていないものは空のフォルダになる。
// 命令を動かされないよう、worktree の index の一覧だけを git で読み、サブモジュールの中では git を流さない。
// .git の有無では見ない(エージェントが .git を消すと、ファイルが残っていても無いように見える)。
async function filledSubmodules(worktree: fspath.Abs, signal?: AbortSignal): Promise<string[]> {
  const out = await run(["-C", worktree.toString(), "ls-files", "--stage", "-z"], signal);
  const filled: string[] = [];
  for (const entry of out.split("\0")) {
    // <モード> <オブジェクト> <段>\t<パス>。160000 はサブモジュール
    if (!entry.startsWith("160000 ")) continue;
    const name = entry.slice(entry.indexOf("\t") + 1);
    // ぶつかっている途中は、同じパスが段ごとに並ぶ
    if (!filled.includes(name) && (await hasEntries(path.join(worktree.toString(), name)))) filled.push(name);
    if (signal?.aborted) throw signal.reason;
  }
  return filled;
}

// hasEntries は dir に中身があるかを返す。無いときとフォルダでないときは false。読めないときは、中身があるものとする。
async function hasEntries(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length > 0;
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    return code !== "ENOENT" && code !== "ENOTDIR";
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
