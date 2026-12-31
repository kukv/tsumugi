// エージェントの Claude Code に設定を読ませる「設定の写し」(configRoot)を作り、起動のたびに戻し、閉じるときに消す infra。
// 写しは origin/<ベース> の detached の worktree で、エージェントごとに root/<エージェントの ID> に置く。
// 起動のたびに消して作り直し、前の写しの中身も git の置き場も信じない。git は本体に対してだけ流し、
// 使うのは worktree add・list・remove と rev-parse だけ。
import { chmod, lstat, mkdir, readdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type * as appsession from "../../app/session/deps";
import type * as apptask from "../../app/task/deps";
import type * as agent from "../../domain/agent/agent";
import { ConflictError, errorText } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { toLower, trimSpace } from "../../domain/strings";
import { exitCode, runEnv } from "../git/git";
import { exitStatus } from "../proc/proc";

// LFS の大きな実体は取らない(読ませるのは設定だけ)。置き換えの参照で別の中身にしない。
const gitEnv = { GIT_LFS_SKIP_SMUDGE: "1", GIT_NO_REPLACE_OBJECTS: "1" };

// 写しは設定を読むためだけなので、本体のフック・fsmonitor・サブモジュールの取り出しは動かさない。
// longpaths は Windows の深いパスのため。
const gitConfig = [
  `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
  "core.fsmonitor=false",
  "core.longpaths=true",
  "submodule.recurse=false",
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

  // prepare は a の写しを消して、origin/<ベース> の中身で作り直す。fetch はしない。
  // 本体かベースが無ければ、今の写しを消さずに断る。
  // 失敗は、起動できない理由を画面に出せるよう ConflictError で包む。取り消しは signal.reason をそのまま投げる。
  prepare(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    return this.run(a, "エージェントに読ませる設定を用意できません", signal, async () => {
      const repoDir = a.repoDir.toString();
      if (!(await hasRepo(repoDir))) throw new Failure("リポジトリの本体が見つかりません");
      const start = await startPoint(a, signal);
      await this.discard(a, signal);
      await mkdir(this.root.toString(), { recursive: true, mode: 0o700 });
      const dir = this.dir(a.id).toString();
      try {
        await git(repoDir, ["worktree", "add", "--detach", dir, start], signal);
        await this.copyLocalSettings(repoDir, dir);
      } catch (e) {
        // 作りかけを残さない
        await this.discard(a).catch((err: unknown) =>
          console.error("作りかけの設定の写しを消せません", { agent: a.id.toString(), err: errorText(err) }),
        );
        throw e;
      }
    });
  }

  // remove は a の写しのフォルダと本体の登録を消す。どちらも無ければ何もしない。
  // 失敗は prepare と同じ理由で ConflictError で包む。
  remove(a: agent.Agent, signal?: AbortSignal): Promise<void> {
    return this.run(a, "エージェントに読ませる設定を消せません", signal, () => this.discard(a, signal));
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

// startPoint は写しを作り始めるコミットを返す。
async function startPoint(a: agent.Agent, signal?: AbortSignal): Promise<string> {
  const ref = `refs/remotes/origin/${a.base.toString()}^{commit}`;
  try {
    return trimSpace(await git(a.repoDir.toString(), ["rev-parse", "--verify", "--quiet", ref], signal));
  } catch (e) {
    if (e instanceof Failure && e.code === 1) throw new Failure(`origin/${a.base.toString()} が見つかりません`, 1, e);
    throw e;
  }
}

async function hasRepo(repoDir: string): Promise<boolean> {
  return (await lstatIfExists(path.join(repoDir, ".git"))) !== undefined;
}

// git は本体 repoDir に対して git を流す。置き場を指定して、親のフォルダのリポを探させない。
// 失敗は Failure、取り消しは signal.reason をそのまま投げる。
async function git(repoDir: string, args: readonly string[], signal?: AbortSignal): Promise<string> {
  const full = [...gitConfig, "-C", repoDir, "--git-dir", path.join(repoDir, ".git"), ...args];
  try {
    return await runEnv(gitEnv, full, signal);
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    const code = exitCode(e);
    // runEnv の文は「git <引数>: exit status N: <標準エラー>」
    const head = `git ${full.join(" ")}: ${exitStatus(code)}: `;
    throw new Failure(code < 0 ? "git を実行できません" : errorText(e).slice(head.length), code, e);
  }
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
