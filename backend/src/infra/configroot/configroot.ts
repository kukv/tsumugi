// エージェントの Claude Code に設定を読ませる「設定の写し」(configRoot)を作り、起動のたびに作り直し、閉じるときに消す infra。
// 写しは detached の worktree で、エージェントごとに root/<エージェントの ID> に置く。元にするコミットは最初に作ったときに
// root/<ID>.commit に控え、以後は同じコミットから作る(手元の参照はエージェントが動かせる)。
// 起動のたびに消して作り直し、前の写しの中身も git の置き場も信じない。git は本体に対してだけ流し、
// 本体を変えるのは worktree add・remove と、控えたコミットが無いときの fetch だけ。
import { chmod, lstat, mkdir, readdir, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type * as appsession from "../../app/session/deps";
import type * as apptask from "../../app/task/deps";
import type * as agent from "../../domain/agent/agent";
import { ConflictError, errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { toLower, trimSpace } from "../../domain/strings";
import { fetchTimeout } from "../git/git";
import * as proc from "../proc/proc";

// LFS の大きな実体は取らない(読ませるのは設定だけ)。置き換えの参照で別の中身にしない。
const gitEnv = { GIT_LFS_SKIP_SMUDGE: "1", GIT_NO_REPLACE_OBJECTS: "1" };

// 写しは設定を読むためだけなので、本体のフック・fsmonitor・サブモジュールの取り出しは動かさない。
// longpaths は Windows の深いパスのため。
const gitConfig = [
  `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
  "core.fsmonitor=false",
  "core.longpaths=true",
  "submodule.recurse=false",
  // commit-graph を書き換えると別のツリーを読ませられる。パックは分けさせない(確かめで 1 つを読む)
  "core.commitGraph=false",
  "pack.packSizeLimit=0",
  // info/sparse-checkout で、設定のファイルを写しから抜かせない
  "core.sparseCheckout=false",
].flatMap((c) => ["-c", c]);

// 画面に出せる理由を持つ失敗(git の標準エラーか決まった文。流したコマンドは含めない)。message はログ用の全文。
class Failure extends Error {
  readonly reason: string;
  // git の終了コード。git 以外の失敗は -1。
  readonly code: number;

  constructor(reason: string, code = -1, cause?: unknown) {
    super(cause === undefined ? reason : errorText(cause), { cause });
    this.name = "Failure";
    this.reason = reason;
    this.code = code;
  }
}

export class ConfigRoots implements appsession.ConfigRoots, apptask.ConfigRootRemover {
  private readonly root: fspath.Abs;
  private readonly platform: NodeJS.Platform;
  // 本体の場所ごとの、呼び出しの列の末尾(同じリポの worktree の操作をぶつけない)。
  private readonly tails = new Map<string, Promise<void>>();

  constructor(root: fspath.Abs, platform: NodeJS.Platform = process.platform) {
    this.root = root;
    this.platform = platform;
  }

  dir(id: agent.ID): fspath.Abs {
    return this.root.join(id.toString());
  }

  // prepare は a の写しを消して、控えたコミットの中身で作り直す。控えが無ければ、手元の origin/<ベース>
  // (無ければ origin のデフォルトブランチ)から作り、写しができたあとで控える。
  // 本体か元のコミットが無ければ、今の写しを消さずに断る。
  // 失敗は、起動できない理由を画面に出せるよう ConflictError で包む。取り消しは signal.reason をそのまま投げる。
  prepare(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    return this.run(a, "エージェントに読ませる設定を用意できません", signal, async () => {
      const repoDir = a.repoDir.toString();
      if (!(await hasRepo(repoDir))) throw new Failure("リポジトリの本体が見つかりません");
      const pinned = await readPin(this.pin(a.id));
      const commit = pinned === undefined ? await baseCommit(a, signal) : await pinnedCommit(repoDir, pinned, signal);
      await this.discard(a, signal);
      await mkdir(this.root.toString(), { recursive: true, mode: 0o700 });
      const dir = this.dir(a.id).toString();
      try {
        await git(repoDir, ["worktree", "add", "--detach", dir, commit], signal);
        await this.verify(a, commit, signal);
        await this.copyLocalSettings(repoDir, dir);
        if (pinned === undefined) await writePin(this.pin(a.id), commit);
      } catch (e) {
        // 作りかけを残さない
        await this.discard(a).catch((err: unknown) =>
          console.error("作りかけの設定の写しを消せません", { agent: a.id.toString(), err: errorText(err) }),
        );
        throw e;
      }
    });
  }

  // remove は a の写しのフォルダと本体の登録と控えを消す。無ければ何もしない。
  // 失敗は prepare と同じ理由で ConflictError で包む。
  remove(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    return this.run(a, "エージェントに読ませる設定を消せません", signal, async () => {
      await this.discard(a, signal);
      await rm(this.pin(a.id), { recursive: true, force: true });
      await rm(`${this.pin(a.id)}.tmp`, { recursive: true, force: true });
    });
  }

  private pin(id: agent.ID): string {
    return `${this.dir(id).toString()}.commit`;
  }

  // verify は、写しに使ったコミットと中身のオブジェクトが ID のとおりかを確かめる。
  // git は取り出すときに確かめないので(手元の置き場はエージェントが書ける)、一時のパックに詰めて
  // index-pack に ID を計算し直させる。バイト列のままなので、改行の指定や古い形のツリーで誤らない。
  private async verify(a: agent.Agent, commit: string, signal?: AbortSignal): Promise<void> {
    const repoDir = a.repoDir.toString();
    const tmp = `${this.dir(a.id).toString()}.verify`;
    try {
      await mkdir(tmp, { mode: 0o700 });
      const list = await git(repoDir, ["rev-list", "--objects", "--no-walk", commit], signal);
      // 各行は「ID パス」。ID だけを渡す
      const ids = list.replaceAll(/ [^\n]*/g, "");
      const name = await git(repoDir, ["pack-objects", "-q", path.join(tmp, "p")], signal, ids);
      await git(repoDir, ["index-pack", "--verify", path.join(tmp, `p-${trimSpace(name)}.pack`)], signal);
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw new Failure("リポジトリの中身を確かめられません", -1, e);
    } finally {
      await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }

  // run は f を本体ごとの列に並べて流し、失敗を包む。並んでいるあいだに取り消されたら、順番を待たずに投げる
  // (前の仕事は止めず、後ろは抜けた分を飛ばして続く)。
  private run(a: agent.Agent, what: string, signal: AbortSignal | undefined, f: () => Promise<void>): Promise<void> {
    const key = a.repoDir.toString();
    let started = false;
    const turn = (this.tails.get(key) ?? Promise.resolve()).then(async () => {
      started = true;
      signal?.throwIfAborted();
      try {
        await f();
      } catch (e) {
        if (signal?.aborted) throw signal.reason;
        throw await this.wrap(what, a, e);
      }
    });
    // 1 つの失敗や取り消しで、後ろを止めない
    const tail = turn.catch(() => {});
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    if (signal === undefined) return turn;
    return new Promise((resolve, reject) => {
      const leave = () => {
        if (!started) reject(signal.reason);
      };
      signal.addEventListener("abort", leave, { once: true });
      if (signal.aborted) leave();
      void turn.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
    });
  }

  // discard はフォルダと、本体の worktree の一覧にあるこの写しの登録を消す。本体が無ければフォルダだけ消す。
  private async discard(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    const dir = this.dir(a.id).toString();
    // 確かめの途中でアプリが終わると残る
    await rm(`${dir}.verify`, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    const st = await lstatIfExists(dir);
    if (st?.isDirectory() === true) {
      await makeWritable(dir);
      // rm はリンク(junction も)をたどらず、リンクだけを消す
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } else if (st !== undefined) {
      await unlink(dir);
    }
    const repoDir = a.repoDir.toString();
    if (!(await hasRepo(repoDir))) return;
    const want = path.join(await realpathIfExists(this.root.toString()), a.id.toString());
    const list = await git(repoDir, ["worktree", "list", "--porcelain"], signal);
    const prefix = "worktree ";
    const found = list
      .split("\n")
      .filter((l) => l.startsWith(prefix))
      .map((l) => l.slice(prefix.length))
      .find((p) => samePath(p, want));
    // フォルダはもう無いので、git は写しの中を見ずに登録だけを消す。prune はほかの消えた worktree の登録も消すので使わない。
    // --force を 2 つ付けると、作っている途中で止まって locked が残った登録も消える
    if (found !== undefined) await git(repoDir, ["worktree", "remove", "--force", "--force", found], signal);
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
    let reason = e instanceof Failure ? e.reason : ((e as NodeJS.ErrnoException).code ?? "原因はログを見てください");
    // macOS では濁点の分かれた形(NFD)とまとまった形が混ざるので、そろえてから伏せる
    reason = reason.normalize("NFC");
    const hidden: [string, string][] = [
      [this.dir(a.id).toString(), "写し"],
      [path.join(await realpathIfExists(this.root.toString()), a.id.toString()), "写し"],
      [a.repoDir.toString(), "本体"],
      [await realpathIfExists(a.repoDir.toString()), "本体"],
    ];
    for (const [p, label] of hidden) {
      const dir = p.normalize("NFC");
      // git は Windows でも / で書く
      reason = reason.replaceAll(dir, label).replaceAll(dir.replaceAll("\\", "/"), label);
    }
    return new ConflictError(`${what}: ${reason}`, { cause: e });
  }
}

// commitOf は rev の指すコミットの ID を返す。手元に無ければ undefined。
async function commitOf(repoDir: string, rev: string, signal?: AbortSignal): Promise<string | undefined> {
  try {
    return trimSpace(await git(repoDir, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], signal));
  } catch (e) {
    if (e instanceof Failure && e.code === 1) return undefined;
    throw e;
  }
}

async function baseCommit(a: agent.Agent, signal?: AbortSignal): Promise<string> {
  for (const name of [a.base.toString(), "HEAD"]) {
    const commit = await commitOf(a.repoDir.toString(), `refs/remotes/origin/${name}`, signal);
    if (commit !== undefined) return commit;
  }
  throw new Failure("元にするブランチが見つかりません");
}

// pinnedCommit は控えたコミットを返す。手元に無ければ(gc など)1 回だけ取り直し、別のコミットには替えない。
async function pinnedCommit(repoDir: string, id: string, signal?: AbortSignal): Promise<string> {
  if ((await commitOf(repoDir, id, signal)) !== undefined) return id;
  try {
    await git(repoDir, ["fetch", "--no-tags", "origin", id], proc.withTimeout(signal, fetchTimeout));
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    console.warn("控えたコミットを取り直せません", { repo: repoDir, err: errorText(e) });
  }
  if ((await commitOf(repoDir, id, signal)) !== undefined) return id;
  throw new Failure("控えたコミットが見つかりません");
}

async function readPin(file: string): Promise<string | undefined> {
  const st = await lstatIfExists(file);
  if (st === undefined) return undefined;
  const id = st.isFile() ? trimSpace(await readFile(file, "utf8")) : "";
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id)) throw new Failure("控えを読めません");
  return id;
}

// writePin は途中の状態が残らないよう、一時ファイルに書いて置き換える。
async function writePin(file: string, commit: string): Promise<void> {
  const tmp = `${file}.tmp`;
  await rm(tmp, { recursive: true, force: true });
  await writeFile(tmp, commit, { flag: "wx", mode: 0o600 });
  await rename(tmp, file);
}

async function hasRepo(repoDir: string): Promise<boolean> {
  return (await lstatIfExists(path.join(repoDir, ".git"))) !== undefined;
}

// git は本体 repoDir に対して git を流し、標準出力を返す。置き場を指定して、親のフォルダのリポを探させない。
// 失敗は Failure、取り消しは signal.reason をそのまま投げる。
async function git(repoDir: string, args: readonly string[], signal?: AbortSignal, stdin?: string): Promise<string> {
  const full = [...gitConfig, "-C", repoDir, "--git-dir", path.join(repoDir, ".git"), ...args];
  let r: proc.RunResult;
  try {
    r = await proc.run("git", full, { env: gitEnv, stdin, signal });
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw new Failure("git を実行できません", -1, e);
  }
  if (r.code === 0) return r.stdout;
  const reason = trimSpace(r.stderr);
  throw new Failure(reason, r.code, new Error(`git ${full.join(" ")}: ${proc.exitStatus(r.code)}: ${reason}`));
}

// makeWritable はフォルダに持ち主の書き込みの権限を付ける(読み取り専用が残ると消せない)。リンクはたどらない。
async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o700);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await makeWritable(path.join(dir, entry.name));
  }
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const x = path.resolve(p).normalize("NFC");
    return process.platform === "win32" ? toLower(x) : x;
  };
  return norm(a) === norm(b);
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
