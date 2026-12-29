// サンドボックスの外で、エージェントの代わりに origin とやり取りし、手元の参照を消す git。
// worktree と本体の refs・objects・index はエージェントが書けるので、そこに仕込まれた命令(hooks、設定、filter など)を動かさない。
// - 作業ファイルに触れる命令(status・diff・add・commit)は流さない。
// - 調べるのと push は、hooks も設定も無い空の置き場(neutral)から、objects と index だけを借りて流す。
// - 本体の参照は、HEAD と commondir だけの置き場(linked)から読み書きする。git は commondir を 1 段しかたどらないので、
//   途中で本体の .git に commondir を仕込まれても、別の置き場には移らない。hooks は切る。
// - 本体に書く git(写しと update-ref)は bubblewrap で包み、本体の .git の外に書けなくする。refs・logs・objects の下に
//   外へのリンクを張られると、git がたどって、外のファイルを書き換えたり消したりするため。
//   鍵と通信の要る取得は、包まずに tsumugi の置き場(inbox)で済ませ、本体へは手元だけで写す。
import { access, constants, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { HostGit as AppHostGit, Place } from "../../app/task/publish";
import { ConflictError, errorText, NotFoundError, quote, ValidationError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import * as outcome from "../../domain/outcome/outcome";
import { toLower } from "../../domain/strings";
import type * as task from "../../domain/task/task";
import * as proc from "../proc/proc";
import { errorName, withTimeout } from "../proc/proc";
import { replaceFile, standIns } from "./excludes";
import { History } from "./history";
import {
  checkAlternates,
  configEnv,
  expandHome,
  followed,
  type Layout,
  layoutOf,
  readSettings,
  requireExact,
  sameRef,
  type Setting,
  type Settings,
  shortRef,
  usedBranches,
} from "./hostplace";
import { checkAll, type Signed, splitCommit, splitTag } from "./signature";

const origin = "origin";
// 手元だけで終わる git を待つ上限。
const localTimeout = 60_000;
// origin とやり取りする git を待つ上限。1Password の承認を待つことがある。
const networkTimeout = 180_000;
// 置き場の HEAD。何も指さない。
const noBranch = "ref: refs/heads/tsumugi\n";
// 何も指さない SHA。
const zeroSha = "0".repeat(40);
// 新しい本物かを見るファイルの数の上限(身代わりの名前のフォルダに、たくさん入っていても待たせない)。
const maxSkipped = 20;
// 読む .gitattributes の大きさの上限。
const maxAttributes = 1 << 20;

// 1 回の操作で使う置き場。
type Work = {
  readonly tmp: string;
  readonly layout: Layout;
  readonly settings: Settings;
  readonly neutral: Readonly<Record<string, string>>;
  readonly linked: Readonly<Record<string, string>>;
};

// origin の参照。
type Remote = { readonly refs: ReadonlyMap<string, string>; readonly head: string | undefined };

export class HostGit implements AppHostGit {
  private readonly dir: string;
  private readonly tools: readonly string[];
  private readonly protocols: string;
  private readonly jail: boolean;

  // dir は tsumugi の置き場(エージェントは書けない)。tools は、worktree のほかにエージェントが書ける場所。
  // protocols は使ってよいつなぎ方(テストで file を足す)。jail は、本体に書く git を bubblewrap で包むか(bubblewrap の無い所のテストでだけ外す)。
  constructor(dir: fspath.Abs, tools: readonly string[], protocols = "ssh:https", jail = true) {
    this.dir = dir.toString();
    this.tools = tools;
    this.protocols = protocols;
    this.jail = jail;
  }

  // settings は、worktree で効く利用者の設定を、出どころを確かめて読む。
  async settings(p: Place, signal?: AbortSignal): Promise<Settings> {
    const { gitDir } = await layoutOf(p.repoDir, p.worktree);
    return readSettings(gitDir, this.untrusted(p), signal);
  }

  async inspect(p: Place, target: task.PushTarget, signal?: AbortSignal): Promise<task.Outgoing> {
    return this.work(p, signal, async (w) => {
      const ref = refOf(target);
      const sha = await this.resolve(w, ref, signal);
      const remote = await this.lsRemote(w, pushUrl(w.settings), signal);
      const ids = [...new Set(remote.refs.values())];
      const known = await this.known(w, ids, signal);
      const tips = [...known].flatMap(([id, type]) => (type === "commit" ? [id] : []));
      const old = remote.refs.get(ref);
      const history = new History((args, stdin) => this.git(w.neutral, [], args, signal, stdin));
      const { commit, tag } = await history.peel(sha);
      const signs = w.settings.on("commit.gpgsign") && commit !== undefined;
      const fresh = signs ? await history.fresh(commit, tips) : [];
      const signed = await checkAll(
        fresh.map((c) => splitCommit(c.body, c.id.length === 64)),
        w.settings,
        w.tmp,
        signal,
      );
      const those = (kind: Signed) => fresh.flatMap((c, i) => (signed[i] === kind ? [c.id] : []));
      const tagged = target.kind === "tag" && w.settings.on("tag.gpgsign");
      return {
        sha,
        remote:
          old === undefined
            ? undefined
            : { sha: old, known: known.has(old), merged: known.has(old) && (await history.descends(sha, old)) },
        seen: (await this.readSeen(p))[ref],
        defaultBranch: remote.head,
        unsigned: those("none"),
        foreign: those("foreign"),
        unsignedTag:
          tagged && (tag === undefined || (await checkAll([splitTag(tag)], w.settings, w.tmp, signal))[0] !== "good"),
        stale: known.size < ids.length,
        prePush: await prePush(w, p, `${ref} ${sha} ${ref} ${old ?? zeroSha}`),
      };
    });
  }

  // clones は本体の設定だけを読む。消えた本体は違うリポとみなし、あるのに読めなければ、確かめられないので断る。
  async clones(repoDir: fspath.Abs, others: readonly fspath.Abs[], signal?: AbortSignal): Promise<fspath.Abs[]> {
    const own = await originOf(repoDir, signal);
    if (own === undefined) throw new NotFoundError(`リモート ${origin} はありません`);
    const found: fspath.Abs[] = [];
    for (const dir of others) {
      if (!(await gone(dir)) && (await originOf(dir, signal)) === own) found.push(dir);
    }
    return found;
  }

  async push(
    p: Place,
    target: task.PushTarget,
    sha: string,
    lease: string | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.work(p, signal, async (w) => {
      const ref = refOf(target);
      // 早送りかどうかを、偽の object にだまされうる手元の git に決めさせず、origin が見た値のままかだけを見させる
      const args = ["push", "--no-verify", "--recurse-submodules=no", `--force-with-lease=${ref}:${lease ?? ""}`];
      try {
        await this.net(w.neutral, w.settings, [...args, "--", pushUrl(w.settings), `${sha}:${ref}`], signal);
      } catch (e) {
        if (!(e instanceof ConflictError) || !(await this.usesLfs(w, sha))) throw e;
        throw new ConflictError(
          `${e.message.replace(/^[^:]*: /, "")}\nこのリポは Git LFS を使っています。LFS のファイルは tsumugi から送れないので、それが原因かもしれません`,
          { cause: e },
        );
      }
      // 送れたあとは、手元の記録に失敗しても、送れなかったことにしない
      try {
        if (target.kind === "branch") {
          const name = `refs/remotes/${origin}/${target.name.toString()}`;
          await this.write(w, ["update-ref", "--no-deref", name, sha]);
        }
        await this.writeSeen(p, { ...(await this.readSeen(p)), [ref]: sha });
      } catch (e) {
        console.warn("push のあとの記録に失敗しました", { err: errorText(e) });
      }
    });
  }

  async fetch(p: Place, remote: string, signal?: AbortSignal): Promise<void> {
    await this.work(p, signal, async (w) => {
      if (!/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(remote)) {
        throw new ValidationError(`リモートの名前 ${quote(remote)} は使えません`);
      }
      const url = w.settings.get(`remote.${remote}.url`);
      if (url === undefined) throw new NotFoundError(`リモート ${remote} はありません`);
      requireUrl(url);
      // 先に聞く。あとで聞くと、取得のあとに進んだ値を「見た」ことにしてしまう
      const seen = remote === origin ? await this.lsRemote(w, pushUrl(w.settings), signal) : undefined;
      await this.receive(w, remote, url, signal);
      if (seen !== undefined) await this.writeSeen(p, Object.fromEntries(seen.refs));
    });
  }

  // receive は remote から inbox に取得し、本体に写す。
  // 今ある参照を先に写しておくので、もう手元にあるものは送らせず、消えたブランチも分かる。
  private async receive(w: Work, remote: string, url: string, signal?: AbortSignal): Promise<void> {
    const inbox = path.join(w.tmp, "inbox");
    await mkdir(path.join(inbox, "refs"), { recursive: true });
    await mkdir(path.join(inbox, "objects", "info"), { recursive: true });
    await writeFile(path.join(inbox, "HEAD"), noBranch);
    await writeFile(path.join(inbox, "objects", "info", "alternates"), `${path.join(w.layout.commonDir, "objects")}\n`);
    // 記号参照(origin/HEAD)は、取得しても消しても変わらないので写さない
    const format = "--format=%(if)%(symref)%(then)%(else)%(objectname) %(refname)%(end)";
    const refs = await this.git(w.linked, noHooks(w.settings), ["for-each-ref", format], signal);
    await writeFile(path.join(inbox, "packed-refs"), refs.replace(/^\n/gm, ""));
    const { GIT_OBJECT_DIRECTORY: _, ...env } = w.neutral;
    const specs = w.settings.all(`remote.${remote}.fetch`);
    const tagOpt = w.settings.get(`remote.${remote}.tagopt`);
    const args = ["fetch", "--prune", "--no-recurse-submodules", "--no-auto-maintenance", "--no-write-fetch-head"];
    if (tagOpt === "--no-tags" || tagOpt === "--tags") args.push(tagOpt);
    await this.net({ ...env, GIT_DIR: inbox }, w.settings, [...args, "--", url, ...specs], signal);
    // 写すのは取得した先の参照。タグは増えたものだけで、手元のタグは消さない
    const dests = specs.flatMap((f) => (f.startsWith("^") ? [] : (f.split(":")[1] ?? "")) || []);
    const copy = ["fetch", "--no-recurse-submodules", "--no-auto-maintenance", "--no-write-fetch-head", "--no-tags"];
    if (dests.length > 0) {
      await this.write(w, [...copy, "--prune", "--", inbox, ...dests.map((d) => `+${d}:${d}`)], signal);
    }
    await this.write(w, [...copy, "--", inbox, "refs/tags/*:refs/tags/*"], signal);
  }

  async inspectRef(
    p: Place,
    target: task.LocalRef,
    kept: readonly string[],
    force: boolean,
    signal?: AbortSignal,
  ): Promise<task.FoundRef> {
    return this.work(p, signal, async (w) => {
      const { commonDir } = w.layout;
      await requireExact(commonDir, refOf(target), "refs");
      const sha = await this.resolve(w, refOf(target), signal);
      await requireExact(commonDir, refOf(target), "logs");
      const origin = target.kind === "tag" ? undefined : await this.ask(w, sha, force, signal);
      // 通信で待つことがあるので、使っている所は最後に見る
      const inUse = await usedBranches(commonDir);
      const main = origin?.kind === "answered" ? (origin.defaultBranch ?? []) : [];
      const aimed = target.kind === "tag" ? [] : await followed(commonDir, [...kept].concat(main));
      const names = target.kind === "tag" ? [] : [...inUse, ...aimed];
      return { sha, inUse, aimed, origin, same: await sameRef(commonDir, target.name.toString(), names) };
    });
  }

  // ask は origin に、デフォルトブランチと、sha がどれかのブランチに入っているかを聞く。
  // git の失敗(つながらない、鍵を断られた、時間切れ)と origin が無いことは、投げずに、聞けなかった理由にする(手元だけでも消せるように)。
  private async ask(w: Work, sha: string, force: boolean, signal?: AbortSignal): Promise<task.Asked> {
    let remote: Remote;
    try {
      remote = await this.lsRemote(w, pushUrl(w.settings), signal);
    } catch (e) {
      if (!(e instanceof ConflictError || e instanceof NotFoundError)) throw e;
      return { kind: "unreachable", reason: e.message.replace(/^[^:]*: /, "") };
    }
    const heads = [...remote.refs].flatMap(([name, id]) => (name.startsWith("refs/heads/") ? [id] : []));
    const ids = [...new Set(heads)];
    const known = await this.known(w, ids, signal);
    const answered = { kind: "answered", defaultBranch: remote.head, stale: known.size < ids.length } as const;
    if (force) return { ...answered, merged: undefined };
    const history = new History((args, stdin) => this.git(w.neutral, [], args, signal, stdin));
    const { commit } = await history.peel(sha);
    const tips = [...known].flatMap(([id, type]) => (type === "commit" ? [id] : []));
    const merged = commit !== undefined && tips.length > 0 && (await history.fresh(commit, tips)).length === 0;
    return { ...answered, merged };
  }

  async deleteRef(p: Place, target: task.LocalRef, sha: string, signal?: AbortSignal): Promise<void> {
    await this.work(p, signal, async (w) => {
      // 調べたあとに置き換えられていないかを、消す直前にもう 1 度見る
      for (const of of ["refs", "logs"] as const) await requireExact(w.layout.commonDir, refOf(target), of);
      await this.write(w, ["update-ref", "--no-deref", "-d", refOf(target), sha], signal);
    });
  }

  async skipped(p: Place, signal?: AbortSignal): Promise<string[]> {
    try {
      const files = (await Promise.all(standIns.map((n) => filled(p.worktree.toString(), n)))).flat();
      if (files.length === 0) return [];
      return await this.work(p, signal, async (w) => {
        const env = { ...w.neutral, GIT_INDEX_FILE: path.join(w.layout.gitDir, "index") };
        const listed = await this.git(env, [], ["ls-files", "--cached", "-z", "--", ...standIns], signal);
        const tracked = new Set(listed.split("\0"));
        return files.filter((f) => !tracked.has(f)).slice(0, maxSkipped);
      });
    } catch (e) {
      console.warn("git に入っていないファイルを調べられません", { err: errorText(e) });
      return [];
    }
  }

  private untrusted(p: Place): string[] {
    return [...p.untrusted.map((d) => d.toString()), p.worktree.toString(), ...this.tools];
  }

  // work は置き場を作って fn を流し、終わったら消す。
  private async work<T>(p: Place, signal: AbortSignal | undefined, fn: (w: Work) => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    const layout = await layoutOf(p.repoDir, p.worktree);
    const settings = await readSettings(layout.gitDir, this.untrusted(p), signal);
    await checkAlternates(layout.commonDir, this.untrusted(p));
    await mkdir(this.dir, { recursive: true });
    const tmp = await mkdtemp(path.join(this.dir, "work-"));
    try {
      const neutral = path.join(tmp, "neutral");
      const linked = path.join(tmp, "linked");
      await mkdir(path.join(neutral, "refs"), { recursive: true });
      await mkdir(path.join(neutral, "objects"));
      await mkdir(linked);
      for (const d of [neutral, linked]) await writeFile(path.join(d, "HEAD"), noBranch);
      await writeFile(path.join(linked, "commondir"), `${layout.commonDir}\n`);
      const env = {
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_ALLOW_PROTOCOL: this.protocols,
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
      };
      return await fn({
        tmp,
        layout,
        settings,
        neutral: { ...env, GIT_DIR: neutral, GIT_OBJECT_DIRECTORY: path.join(layout.commonDir, "objects") },
        linked: { ...env, GIT_DIR: linked },
      });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  // write は、本体の参照と objects を書く git を、本体の .git の外に書けないようにして流す。鍵も通信も要らないものだけにする。
  // .git の直下は、packed-refs の置き換えのために開け、ほかの git に命令や指し先を読ませるものは塞ぐ。
  private write(w: Work, args: readonly string[], signal?: AbortSignal): Promise<string> {
    const env = { ...w.linked, GIT_ALLOW_PROTOCOL: "file", ...configEnv(noHooks(w.settings)) };
    if (!this.jail) return exec(env, args, localTimeout, signal);
    const common = w.layout.commonDir;
    const closed = ["HEAD", "commondir", "config", "config.worktree", "hooks", "index", "modules", "worktrees"].flatMap(
      (n) => ["--ro-bind-try", path.join(common, n), path.join(common, n)],
    );
    // /dev は新しく作る。本物を見せると /dev/shm に書ける
    // pid も分ける。外のプロセスの /proc/<pid>/root を通って外に書けず、止めたときに中の子孫も残らない
    const jail = ["--die-with-parent", "--unshare-net", "--unshare-pid"];
    jail.push("--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc");
    const open = ["--bind", w.tmp, w.tmp, "--bind", common, common];
    return exec(env, args, localTimeout, signal, undefined, [...jail, ...open, ...closed, "--", "git"]);
  }

  // git は手元だけで終わる git を流す。commit-graph はエージェントが書けて親を偽れるので使わない。
  private git(
    env: Readonly<Record<string, string>>,
    config: readonly (readonly [string, string])[],
    args: readonly string[],
    signal?: AbortSignal,
    stdin?: string,
  ): Promise<string> {
    return exec(
      { ...env, ...configEnv([["core.commitGraph", "false"], ...config]) },
      args,
      localTimeout,
      signal,
      stdin,
    );
  }

  private net(
    env: Readonly<Record<string, string>>,
    settings: Settings,
    args: readonly string[],
    signal?: AbortSignal,
    config: readonly (readonly [string, string])[] = [],
  ): Promise<string> {
    const pass = settings.transport().map((e: Setting) => [e.key, e.value] as const);
    return exec({ ...env, ...configEnv([...pass, ...config]) }, args, networkTimeout, signal);
  }

  private async resolve(w: Work, ref: string, signal?: AbortSignal): Promise<string> {
    try {
      return (
        await this.git(w.linked, noHooks(w.settings), ["rev-parse", "--verify", "--quiet", ref], signal)
      ).trimEnd();
    } catch (e) {
      signal?.throwIfAborted();
      throw new NotFoundError(`${shortRef(ref)} はありません`, { cause: e });
    }
  }

  private async lsRemote(w: Work, url: string, signal?: AbortSignal): Promise<Remote> {
    const args = ["ls-remote", "--symref", "--", url, "HEAD", "refs/heads/*", "refs/tags/*"];
    const refs = new Map<string, string>();
    let head: string | undefined;
    for (const l of (await this.net(w.neutral, w.settings, args, signal)).split("\n")) {
      const [value = "", name = ""] = l.split("\t");
      if (value.startsWith("ref: ")) {
        if (name === "HEAD") head = value.slice("ref: ".length).replace(/^refs\/heads\//, "");
      } else if (name.startsWith("refs/")) {
        refs.set(name, value);
      }
    }
    return { refs, head };
  }

  // known は ids のうち、手元にあるものと、その種類を返す。
  private async known(w: Work, ids: readonly string[], signal?: AbortSignal): Promise<Map<string, string>> {
    const out = await this.git(
      w.neutral,
      [],
      ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
      signal,
      ids.map((id) => `${id}\n`).join(""),
    );
    const found = out.split("\n").flatMap((l) => {
      const m = /^([0-9a-f]+) (commit|tag|tree|blob)$/.exec(l);
      return m?.[1] === undefined || m[2] === undefined ? [] : [[m[1], m[2]] as const];
    });
    return new Map(found);
  }

  // usesLfs は、リポの一番上の .gitattributes が LFS を使っているかを返す。読めないか大きすぎれば、使っていないとみなす。
  private async usesLfs(w: Work, sha: string): Promise<boolean> {
    try {
      const name = `${sha}:.gitattributes`;
      const size = Number(await this.git(w.neutral, [], ["cat-file", "-s", name]));
      if (!(size <= maxAttributes)) return false;
      return (await this.git(w.neutral, [], ["cat-file", "blob", name])).includes("filter=lfs");
    } catch {
      return false;
    }
  }

  private seenFile(p: Place): string {
    return path.join(
      this.dir,
      "seen",
      `${new Bun.CryptoHasher("sha256").update(p.repoDir.toString()).digest("hex")}.json`,
    );
  }

  // readSeen は、origin の参照ごとの、最後に取得か push で見た値。
  // refs/remotes はエージェントが書けるので、force の確かめにはこちらを使う。壊れていれば、見ていないものとして扱う。
  private async readSeen(p: Place): Promise<Record<string, string>> {
    try {
      const v: unknown = JSON.parse(await readFile(this.seenFile(p), "utf8"));
      return typeof v === "object" && v !== null ? (v as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  private writeSeen(p: Place, seen: Readonly<Record<string, string>>): Promise<void> {
    return replaceFile(this.seenFile(p), JSON.stringify(seen), 0o600);
  }
}

// exec は git を流して標準出力を返す。0 以外で終わったら、git の理由を ConflictError で投げる。
// jail は、git を包む bwrap の引数。
// cat-file --batch の出力は、長さをバイトで数えて切り分けるので latin1 で読む。
async function exec(
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  ms: number,
  signal: AbortSignal | undefined,
  stdin?: string,
  jail?: readonly string[],
): Promise<string> {
  const batch = args.includes("--batch");
  let r: proc.RunResult;
  try {
    r = await proc.run(jail === undefined ? "git" : "bwrap", [...(jail ?? []), ...args], {
      cwd: env["GIT_DIR"] ?? "/",
      env,
      signal: withTimeout(signal, ms),
      ...(stdin === undefined ? {} : { stdin }),
      ...(batch ? { decode: (b: Buffer) => b.toString("latin1") } : {}),
    });
  } catch (e) {
    if (signal?.aborted || errorName(e) !== "TimeoutError") throw e;
    throw new ConflictError(`git ${args[0]} が ${ms / 1000} 秒で終わりませんでした`, { cause: e });
  }
  if (r.code !== 0) {
    console.warn("tsumugi から流した git が失敗しました", { sub: args[0], code: r.code, err: r.stderr });
    throw new ConflictError(`git ${args[0]} に失敗しました: ${r.stderr.trimEnd()}`);
  }
  return r.stdout;
}

// gone は、本体の dir が無いか、あっても .git が無いか。調べられないときは、あるものとして扱う。
async function gone(dir: fspath.Abs): Promise<boolean> {
  try {
    await lstat(dir.join(".git").toString());
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT";
  }
}

// originOf は、本体の origin の、書き方の違いをならした名前。origin が無ければ undefined、読めなければ投げる。
async function originOf(repoDir: fspath.Abs, signal?: AbortSignal): Promise<string | undefined> {
  const dir = repoDir.join(".git").toString();
  const r = await proc.run("git", ["remote", "get-url", "--push", origin], {
    cwd: path.parse(dir).root,
    // エージェントが書ける commondir を読ませない
    env: { GIT_DIR: dir, GIT_COMMON_DIR: dir },
    signal: withTimeout(signal, localTimeout),
  });
  // 終了コード 2 は origin が無い
  if (r.code === 2) return undefined;
  if (r.code !== 0) {
    throw new ConflictError(
      `リポジトリの origin を読めないため、ほかのエージェントのブランチかを確かめられません: ${repoDir.toString()}`,
    );
  }
  const url = r.stdout.trimEnd();
  try {
    const { host, owner, name } = outcome.parseOriginURL(url);
    return toLower(`${host.replace(/^ssh\.(github\.com)$/i, "$1")}/${owner}/${name}`);
  } catch (e) {
    if (e instanceof ValidationError) return url;
    throw e;
  }
}

function refOf(t: task.LocalRef): string {
  return `refs/${t.kind === "tag" ? "tags" : "heads"}/${t.name.toString()}`;
}

// pushUrl は origin に送る URL。いくつも書いてあれば最初のもの。
function pushUrl(s: Settings): string {
  const url = s.all(`remote.${origin}.pushurl`)[0] ?? s.all(`remote.${origin}.url`)[0];
  if (url === undefined) throw new NotFoundError(`リモート ${origin} はありません`);
  requireUrl(url);
  return url;
}

// requireUrl は、オプションや、コマンドを動かす書き方(ext:: など)を断る。つなぎ方は GIT_ALLOW_PROTOCOL でも縛る。
function requireUrl(url: string): void {
  if (url.startsWith("-") || /^[A-Za-z0-9+.-]+::/.test(url)) {
    throw new ConflictError(`リモートの URL ${quote(url)} は使えません`);
  }
}

// noHooks は、本体の設定を読む git に hooks を動かさせない設定。
// core.hooksPath だけでは、設定に書いた hooks(hook.<名前>.command)が止まらない。
function noHooks(s: Settings): (readonly [string, string])[] {
  const names = new Set<string>(["reference-transaction", "pre-auto-gc", "post-rewrite"]);
  for (const e of s.entries) {
    const m = /^hook\.(.+)\.[^.]+$/s.exec(e.key);
    if (m?.[1] !== undefined) names.add(m[1]);
  }
  return [["core.hooksPath", "/dev/null"], ...[...names].map((n) => [`hook.${n}.enabled`, "false"] as const)];
}

// prePush は、リポに pre-push フックがあれば、サンドボックスの中で流すコマンドを返す。外では流さない。
async function prePush(w: Work, p: Place, line: string): Promise<string | undefined> {
  const args = `${origin} ${shellQuote(pushUrl(w.settings))}`;
  const dir = expandHome(w.settings.get("core.hookspath") ?? path.join(w.layout.commonDir, "hooks"));
  const file = path.resolve(p.worktree.toString(), dir, "pre-push");
  const feed = `printf '%s\\n' ${shellQuote(line)}`;
  try {
    await access(file, constants.X_OK);
    return `${feed} | ${shellQuote(file)} ${args}`;
  } catch {
    // フックのファイルは無い
  }
  const named = w.settings.entries.some((e) => /^hook\..+\.event$/s.test(e.key) && e.value === "pre-push");
  if (!named) return undefined;
  return `${feed} > "$TMPDIR/pre-push" && git hook run --to-stdin="$TMPDIR/pre-push" pre-push -- ${args}`;
}

function shellQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

// filled は、worktree の name が中身のあるファイルならそれを、フォルダなら中のそれらを、worktree からの相対パスで返す。
// リンクはたどらない。
async function filled(worktree: string, name: string): Promise<string[]> {
  const st = await lstat(path.join(worktree, name)).catch(() => undefined);
  if (st?.isFile()) return st.size > 0 ? [name] : [];
  if (!st?.isDirectory()) return [];
  const out: string[] = [];
  for (const child of await readdir(path.join(worktree, name))) {
    if (out.length >= maxSkipped) break;
    out.push(...(await filled(worktree, `${name}/${child}`)));
  }
  return out;
}
