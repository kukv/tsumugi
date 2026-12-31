// エージェントの Claude Code に設定を読ませる「設定の写し」(configRoot)を作り、起動のたびに戻し、閉じるときに消す infra。
// 写しは origin/<ベース> の detached の worktree で、エージェントごとに root/<エージェントの ID> に置く。
// 本体に対しては worktree add と worktree remove だけを使い、checkout・reset・clean は写しの中だけで流す。
import { lstat, mkdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type * as appsession from "../../app/session/deps";
import type * as apptask from "../../app/task/deps";
import type * as agent from "../../domain/agent/agent";
import { ConflictError, errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { toLower, trimSpace } from "../../domain/strings";
import { exitCode, runEnv } from "../git/git";
import { exitStatus } from "../proc/proc";

// LFS の大きな実体は取らない(読ませるのは設定だけ)。
const gitEnv = { GIT_LFS_SKIP_SMUDGE: "1" };

// git の失敗。reason は git の標準エラーだけで、流したコマンドは含めない(message はログ用の全文)。
class GitError extends Error {
  readonly reason: string;

  constructor(reason: string, cause: unknown) {
    super(errorText(cause), { cause });
    this.name = "GitError";
    this.reason = reason;
  }
}

export class ConfigRoots implements appsession.ConfigRoots, apptask.ConfigRootRemover {
  private readonly root: fspath.Abs;
  private readonly platform: NodeJS.Platform;
  // 呼び出しを直列にする(同じリポで、作ると消すがぶつからないように)。
  private tail: Promise<unknown> = Promise.resolve();

  constructor(root: fspath.Abs, platform: NodeJS.Platform = process.platform) {
    this.root = root;
    this.platform = platform;
  }

  dir(id: agent.ID): fspath.Abs {
    return this.root.join(id.toString());
  }

  // prepare は a の写しを origin/<ベース> の中身にする(無ければ作る)。fetch はしない。
  // origin/<ベース> が無ければ、今ある写しのコミットに戻して使う。
  // 失敗は、起動できない理由を画面に出せるよう ConflictError で包む。取り消しは signal.reason をそのまま投げる。
  prepare(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    return this.serial(async () => {
      signal?.throwIfAborted();
      try {
        await this.prepareLocked(a, signal);
      } catch (e) {
        if (signal?.aborted) throw signal.reason;
        throw await this.wrap("エージェントに読ませる設定を用意できません", a, e);
      }
    });
  }

  // remove は a の写しのフォルダと本体の登録を消す。どちらも無ければ何もしない。
  // 失敗は prepare と同じ理由で ConflictError で包む。
  remove(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    return this.serial(async () => {
      signal?.throwIfAborted();
      try {
        await this.removeLocked(a, signal);
      } catch (e) {
        if (signal?.aborted) throw signal.reason;
        throw await this.wrap("エージェントに読ませる設定を消せません", a, e);
      }
    });
  }

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const result = this.tail.then(f);
    // 1 つの失敗や取り消しで、後ろを止めない
    this.tail = result.catch(() => {});
    return result;
  }

  private async prepareLocked(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    const dir = this.dir(a.id).toString();
    await mkdir(this.root.toString(), { recursive: true, mode: 0o700 });
    const st = await lstatIfExists(dir);
    // リンクやファイルは、それ自体だけを消す(行き先は消さない)
    if (st !== undefined && !st.isDirectory()) await unlink(dir);
    if (st?.isDirectory() !== true || !(await this.restore(a, dir, signal))) {
      await this.add(a, dir, signal);
    }
    await this.copyLocalSettings(a.repoDir.toString(), dir);
  }

  // restore は今ある写しを戻して true を返す。写しが壊れているなどで戻せなければ false を返す。
  private async restore(a: agent.Agent, dir: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const repoDir = a.repoDir.toString();
      const admin = await adminDir(repoDir, dir, signal);
      if (admin === undefined) return false;
      // git の置き場と作業ツリーを指定して、ほかのリポを探させない
      const inCopy = (...args: string[]) => git(["-C", dir, "--git-dir", admin, "--work-tree", dir, ...args], signal);
      const base = baseRef(a);
      if (await hasCommit(repoDir, base, signal)) await inCopy("checkout", "--force", "--detach", base);
      else await inCopy("reset", "--hard");
      // -ff はネストしたリポも消す
      await inCopy("clean", "-ffdx");
      return true;
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      console.warn("設定の写しを戻せないので作り直します", { agent: a.id.toString(), err: errorText(e) });
      return false;
    }
  }

  // add は dir の古い写しを消してから作る。失敗か取り消しなら、作りかけを消す。
  private async add(a: agent.Agent, dir: string, signal?: AbortSignal): Promise<void> {
    await this.removeLocked(a, signal);
    try {
      await git(["-C", a.repoDir.toString(), "worktree", "add", "--detach", dir, baseRef(a)], signal);
    } catch (e) {
      try {
        await this.removeLocked(a);
      } catch (err) {
        console.error("作りかけの設定の写しを消せません", { agent: a.id.toString(), err: errorText(err) });
      }
      throw e;
    }
  }

  private async removeLocked(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    const dir = this.dir(a.id).toString();
    const st = await lstatIfExists(dir);
    if (st !== undefined) {
      // rm はリンク(junction も)をたどらず、リンクだけを消す
      if (st.isDirectory()) await rm(dir, { recursive: true, force: true });
      else await unlink(dir);
    }
    const repoDir = a.repoDir.toString();
    if ((await lstatIfExists(path.join(repoDir, ".git"))) === undefined) return;
    const root = await realpathIfExists(this.root.toString());
    const want = path.join(root, a.id.toString());
    const list = await git(["-C", repoDir, "worktree", "list", "--porcelain"], signal);
    const prefix = "worktree ";
    if (!list.split("\n").some((l) => l.startsWith(prefix) && samePath(l.slice(prefix.length), want))) return;
    // prune はほかの消えた worktree の登録も消すので、この写しの登録だけを消す。
    // --force を 2 つ付けると、作っている途中で止まって locked が残った登録も消える
    await git(["-C", repoDir, "worktree", "remove", "--force", "--force", want], signal);
  }

  // copyLocalSettings は、本体の個人の設定(.claude/settings.local.json)を写しに置く。
  // Claude Code は macOS では worktree でも本体のこのファイルを読むので、今と同じになる。
  // リンクは読まず、書かない(写しの外に書かないように)。
  private async copyLocalSettings(repoDir: string, dir: string): Promise<void> {
    if (this.platform !== "darwin") return;
    const src = path.join(repoDir, ".claude", "settings.local.json");
    if ((await lstatIfExists(src))?.isFile() !== true) return;
    const body = await readFile(src);
    const claudeDir = path.join(dir, ".claude");
    const parent = await lstatIfExists(claudeDir);
    if (parent === undefined) await mkdir(claudeDir);
    else if (!parent.isDirectory()) return;
    const dest = path.join(claudeDir, "settings.local.json");
    const old = await lstatIfExists(dest);
    if (old?.isDirectory() === true) return;
    if (old !== undefined) await unlink(dest);
    await writeFile(dest, body, { flag: "wx", mode: 0o600 });
  }

  // wrap は画面に出すエラーを作る。理由は git の標準エラーか fs の失敗の種類だけにし、写しと本体のパスは伏せる。
  // 全文はログに出す。
  private async wrap(what: string, a: agent.Agent, e: unknown): Promise<ConflictError> {
    console.error(what, { agent: a.id.toString(), err: errorText(e) });
    let reason = e instanceof GitError ? e.reason : ((e as NodeJS.ErrnoException).code ?? "原因はログを見てください");
    const hidden: [string, string][] = [
      [this.dir(a.id).toString(), "写し"],
      [path.join(await realpathIfExists(this.root.toString()), a.id.toString()), "写し"],
      [a.repoDir.toString(), "本体"],
      [await realpathIfExists(a.repoDir.toString()), "本体"],
    ];
    for (const [dir, label] of hidden) {
      // git は Windows でも / で書く
      reason = reason.replaceAll(dir, label).replaceAll(dir.replaceAll("\\", "/"), label);
    }
    return new ConflictError(`${what}: ${reason}`, { cause: e });
  }
}

function baseRef(a: agent.Agent): string {
  return `refs/remotes/origin/${a.base.toString()}`;
}

// git を流す。失敗は GitError、取り消しは signal.reason をそのまま投げる。
async function git(args: readonly string[], signal?: AbortSignal): Promise<string> {
  try {
    return await runEnv(gitEnv, args, signal);
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    const code = exitCode(e);
    // runEnv の文は「git <引数>: exit status N: <標準エラー>」
    const head = `git ${args.join(" ")}: ${exitStatus(code)}: `;
    throw new GitError(code < 0 ? "git を実行できません" : errorText(e).slice(head.length), e);
  }
}

async function hasCommit(repoDir: string, ref: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await git(["-C", repoDir, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], signal);
    return true;
  } catch (e) {
    if (e instanceof GitError && exitCode(e.cause) === 1) return false;
    throw e;
  }
}

// adminDir は、dir が本体 repoDir の worktree なら、その git の置き場を返す。違えば undefined。
// 確かめずに dir で git を流すと、.git が壊れているときに親のフォルダのリポを見つけて書き換えうる。
async function adminDir(repoDir: string, dir: string, signal?: AbortSignal): Promise<string | undefined> {
  const out = await git(["-C", repoDir, "rev-parse", "--path-format=absolute", "--git-common-dir"], signal);
  const worktrees = path.join(await realpath(trimSpace(out)), "worktrees");
  const dotGit = path.join(dir, ".git");
  if ((await lstatIfExists(dotGit))?.isFile() !== true) return undefined;
  const target = /^gitdir: ([^\r\n]+)/.exec(await readFile(dotGit, "utf8"))?.[1];
  if (target === undefined) return undefined;
  const admin = await realpathIfExists(path.resolve(dir, target));
  if (!samePath(path.dirname(admin), worktrees)) return undefined;
  // 置き場の側も、この写しを指していること
  const back = trimSpace(await readFile(path.join(admin, "gitdir"), "utf8"));
  if (!samePath(await realpathIfExists(path.resolve(admin, back)), await realpath(dotGit))) return undefined;
  return admin;
}

function samePath(a: string, b: string): boolean {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return process.platform === "win32" ? toLower(x) === toLower(y) : x === y;
}

async function lstatIfExists(p: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(p);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw e;
  }
}

// realpathIfExists はリンクをたどった本当のパスを返す。たどれなければ p のまま返す。
async function realpathIfExists(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    return p;
  }
}
