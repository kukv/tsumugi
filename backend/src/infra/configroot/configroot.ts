// エージェントの Claude Code に設定を読ませる「設定の写し」(configRoot)を作り、起動のたびに作り直し、閉じるときに消す infra。
// 写しは detached の worktree で、エージェントごとに root/<エージェントの ID> に置く。元にするコミットは最初に作ったときに
// root/<ID>.commit に控え、以後は同じコミットから作る。手元の参照もオブジェクトの置き場もエージェントが書けるので、
// コミットは origin に聞いて決め、中身は確かめたパックだけから取り出す。
// 起動のたびに消して作り直し、前の写しの中身も git の置き場も信じない。git は本体に対してだけ流し、
// 本体を変えるのは worktree add・remove と、コミットが手元に無いときの fetch だけ。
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
import { dropOutsideLinks } from "./links";

// LFS の大きな実体は取らない(読ませるのは設定だけ)。置き換えの参照で別の中身にしない。
const gitEnv = { GIT_LFS_SKIP_SMUDGE: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0" };

// origin が答えないと、同じ本体のエージェントが順に待つので、fetch より短くする。
const lsRemoteTimeout = 10_000;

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
  // 写しの git の置き場は Bash から書けないので、reflog があると git gc の整理が止まる
  "core.logAllRefUpdates=false",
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

  // prepare は a の写しを消して、控えたコミットの中身で作り直す。控えが無ければ origin に聞いて決め(firstCommit)、
  // 写しができたあとで控える。
  // 本体か元のコミットが無ければ、今の写しを消さずに断る。
  // 失敗は、起動できない理由を画面に出せるよう ConflictError で包む。取り消しは signal.reason をそのまま投げる。
  prepare(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    return this.run(a, "エージェントに読ませる設定を用意できません", signal, async () => {
      const repoDir = a.repoDir.toString();
      if (!(await hasRepo(repoDir))) throw new Failure("リポジトリの本体が見つかりません");
      if (await redirected(repoDir)) throw new Failure("リポジトリの本体の .git が書き換えられています");
      const pinned = await readPin(this.pin(a.id));
      const { commit, pin } = pinned === undefined ? await firstCommit(a, signal) : { commit: pinned, pin: false };
      if (pinned !== undefined && !(await fetched(a, pinned, signal))) {
        throw new Failure(
          "設定の元にしたコミットが見つかりません。ネットワークにつながっていれば、エージェントを作り直してください",
        );
      }
      await this.discard(a, signal);
      await mkdir(this.root.toString(), { recursive: true, mode: 0o700 });
      const dir = this.dir(a.id).toString();
      try {
        await this.checkout(a, commit, signal);
        await this.copyLocalSettings(repoDir, dir);
        // 写しの外のファイルを、設定として読ませない
        const links = await dropOutsideLinks(dir, signal);
        if (links.length > 0) {
          console.warn("設定の写しから、リポの中で完結しないリンクを外しました", { agent: a.id.toString(), links });
        }
        if (pin) await writePin(this.pin(a.id), commit);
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

  // checkout は commit の中身を一時のオブジェクトの置き場の 1 つのパックに詰め、ID を確かめてから、そこだけを読んで写しを作る。
  // git は取り出すときに ID を確かめず、同じ ID が別々のパックにあると読む順で中身が変わる。
  private async checkout(a: agent.Agent, commit: string, signal?: AbortSignal): Promise<void> {
    const repoDir = a.repoDir.toString();
    const dir = this.dir(a.id).toString();
    const tmp = `${dir}.verify`;
    try {
      const prefix = path.join(tmp, "pack", "p");
      try {
        await mkdir(path.dirname(prefix), { recursive: true, mode: 0o700 });
        // partial clone で足りないブロブは「?ID」で出させ、pack-objects にまとめて取らせる(1 つずつ取りに行かせない)。
        // 足りないツリーの下は「?ID」にも出ないので、先にツリーだけを読んで取らせる
        const args = ["rev-list", "--objects", "--no-walk"];
        await git(repoDir, [...args, "--filter=blob:none", commit], signal);
        const list = await git(repoDir, [...args, "--missing=print", commit], signal);
        // 各行は「ID パス」か「?ID」。ID だけを渡す
        const stdin = list.replaceAll(/^\?| [^\n]*/gm, "");
        const name = trimSpace(await git(repoDir, ["pack-objects", "-q", prefix], signal, { stdin }));
        // index-pack はパックの中身から ID を計算し直す
        await git(repoDir, ["index-pack", "--verify", `${prefix}-${name}.pack`], signal);
      } catch (e) {
        if (signal?.aborted) throw signal.reason;
        throw new Failure("リポジトリの中身を確かめられません", -1, e);
      }
      // 本体の置き場と alternates は読ませず、足りないものを取りにも行かせない
      const env = { GIT_OBJECT_DIRECTORY: tmp, GIT_ALTERNATE_OBJECT_DIRECTORIES: "", GIT_NO_LAZY_FETCH: "1" };
      await git(repoDir, ["worktree", "add", "--detach", dir, commit], signal, { env });
    } finally {
      // 写しができていれば、消せなくても失敗にしない(次の起動の始めに消す)
      await removeDir(tmp).catch((err: unknown) =>
        console.warn("設定の写しの一時の置き場を消せません", { agent: a.id.toString(), err: errorText(err) }),
      );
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

  // discard はフォルダと、本体の worktree の一覧にあるこの写しの登録を消す。本体が無いか差し替えられていればフォルダだけ消す。
  private async discard(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    const dir = this.dir(a.id).toString();
    // 一時の置き場は、途中でアプリが終わると残る
    await removeDir(`${dir}.verify`);
    await removeDir(dir);
    const repoDir = a.repoDir.toString();
    if (!(await hasRepo(repoDir)) || (await redirected(repoDir))) return;
    const want = path.join(await realpathIfExists(this.root.toString()), a.id.toString());
    const list = await git(repoDir, ["worktree", "list", "--porcelain"], signal);
    const prefix = "worktree ";
    const found = list
      .split("\n")
      .filter((l) => l.startsWith(prefix))
      .map((l) => l.slice(prefix.length))
      // 登録は短い名前(Windows)やリンク越しの置き場所で書かれることもあるので、git に渡すパスそのものとも比べる
      .filter((p) => samePath(p, want) || samePath(p, dir));
    // フォルダはもう無いので、git は写しの中を見ずに登録だけを消す。prune はほかの消えた worktree の登録も消すので使わない。
    // --force を 2 つ付けると、作っている途中で止まって locked が残った登録も消える。
    // ほかの登録の指し先が書き換えられると同じパスが 2 つ並ぶので、全部消す
    for (const p of found) await git(repoDir, ["worktree", "remove", "--force", "--force", p], signal);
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

// firstCommit は控えが無いときの元のコミットを決める。origin に聞いた origin/<ベース>、無ければ HEAD を使い、控える。
// origin に聞けなければ、手元の参照で作るが控えない(次の起動でもう一度聞く)。
async function firstCommit(a: agent.Agent, signal?: AbortSignal): Promise<{ commit: string; pin: boolean }> {
  const repoDir = a.repoDir.toString();
  const base = `refs/heads/${a.base.toString()}`;
  let out: string;
  try {
    const args = ["ls-remote", "--symref", "origin", "HEAD", base];
    out = await git(repoDir, args, proc.withTimeout(signal, lsRemoteTimeout));
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    console.warn("origin に聞けないので、手元の参照から作ります", { agent: a.id.toString(), err: brief(e) });
    for (const name of [a.base.toString(), "HEAD"]) {
      const commit = await commitOf(repoDir, `refs/remotes/origin/${name}`, signal);
      if (commit !== undefined) return { commit, pin: false };
    }
    throw new Failure("元にするブランチが見つかりません");
  }
  // 行は「ID<タブ>参照名」。HEAD の指す先を示す「ref: …」の行は使わない
  const lines = out.split("\n").map((l) => l.split("\t"));
  const commit = [base, "HEAD"]
    .map((ref) => lines.find(([id, name]) => name === ref && id?.startsWith("ref: ") === false)?.[0])
    .find((id) => id !== undefined);
  if (commit === undefined) throw new Failure("元にするブランチが見つかりません");
  if (!(await fetched(a, commit, signal))) throw new Failure("元にするコミットを取得できません");
  return { commit, pin: true };
}

// brief はログに出す短い理由。git の標準エラーにはパスや origin の URL が入るので、終了コードか種類(TimeoutError など)だけにする。
function brief(e: unknown): string {
  return e instanceof Failure ? proc.exitStatus(e.code) : (e as Error).name;
}

// fetched はコミット id が手元にあるかを返す。無ければ(gc など)1 回だけ取りに行く。
async function fetched(a: agent.Agent, id: string, signal?: AbortSignal): Promise<boolean> {
  const repoDir = a.repoDir.toString();
  if ((await commitOf(repoDir, id, signal)) !== undefined) return true;
  try {
    await git(
      repoDir,
      ["fetch", "--no-tags", "--no-write-fetch-head", "origin", id],
      proc.withTimeout(signal, fetchTimeout),
    );
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    console.warn("コミットを取得できません", { agent: a.id.toString(), err: brief(e) });
  }
  return (await commitOf(repoDir, id, signal)) !== undefined;
}

async function readPin(file: string): Promise<string | undefined> {
  const st = await lstatIfExists(file);
  if (st === undefined) return undefined;
  const id = st.isFile() ? trimSpace(await readFile(file, "utf8")) : "";
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id))
    throw new Failure("設定の元にしたコミットの記録を読めません。エージェントを作り直してください");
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

// redirected は本体の .git に commondir があるか(普段は無い。git が設定も参照もその先から読む)。
async function redirected(repoDir: string): Promise<boolean> {
  return (await lstatIfExists(path.join(repoDir, ".git", "commondir"))) !== undefined;
}

// git は本体 repoDir に対して git を流し、標準出力を返す。置き場を指定して、親のフォルダのリポを探させない。
// 失敗は Failure、取り消しは signal.reason をそのまま投げる。
async function git(
  repoDir: string,
  args: readonly string[],
  signal?: AbortSignal,
  opts: { readonly stdin?: string; readonly env?: Readonly<Record<string, string>> } = {},
): Promise<string> {
  const full = [...gitConfig, "-C", repoDir, "--git-dir", path.join(repoDir, ".git"), ...args];
  let r: proc.RunResult;
  try {
    r = await proc.run("git", full, { env: { ...gitEnv, ...opts.env }, stdin: opts.stdin, signal });
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw new Failure("git を実行できません", -1, e);
  }
  if (r.code === 0) return r.stdout;
  const reason = trimSpace(r.stderr);
  throw new Failure(reason, r.code, new Error(`git ${full.join(" ")}: ${proc.exitStatus(r.code)}: ${reason}`));
}

// removeDir はフォルダ(かリンク、ファイル)を消す。リンク(junction も)はたどらず、リンクだけを消す。
async function removeDir(p: string): Promise<void> {
  const st = await lstatIfExists(p);
  if (st?.isDirectory() === true) {
    await makeWritable(p);
    await rm(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } else if (st !== undefined) {
    await unlink(p);
  }
}

// makeWritable は読み取り専用を外す(残ると消せない)。リンクはたどらない。
// ファイルは Windows だけ(ほかの OS では消すのに要らず、ハードリンクの先の権限まで変わる)。
async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o700);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await makeWritable(path.join(dir, entry.name));
    else if (process.platform === "win32" && entry.isFile()) await chmod(path.join(dir, entry.name), 0o600);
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
