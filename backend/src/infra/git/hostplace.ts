// サンドボックスの外で、エージェントの worktree の git を流すための下調べ。
// 本体の .git の objects・refs・logs と、worktree の git の置き場は、エージェントが書ける。
// 指し先を差し替えて、別の置き場(hooks や設定)を読ませられないよう、git を流す前に形を確かめ、設定は出どころを確かめてから使う。
import { constants, lstat, open, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { ConflictError, NotFoundError } from "../../domain/errors";
import type * as fspath from "../../domain/fspath/fspath";
import { toLower } from "../../domain/strings";
import * as proc from "../proc/proc";
import { withTimeout } from "../proc/proc";

const configTimeout = 10_000;

// 本体の共通の置き場(commonDir)と、worktree の置き場(gitDir)。どちらも実パス。
export type Layout = { readonly commonDir: string; readonly gitDir: string };

// 設定の 1 項目。key は節と名前だけを小文字にした形(git と同じ)。origin は書いてあるファイル。
export type Setting = { readonly key: string; readonly value: string; readonly origin: string };

// 利用者の設定。同じ名前は、後ろのものが勝つ。
export class Settings {
  readonly entries: readonly Setting[];

  constructor(entries: readonly Setting[]) {
    this.entries = entries;
  }

  get(key: string): string | undefined {
    return this.entries.findLast((e) => e.key === key)?.value;
  }

  all(key: string): string[] {
    return this.entries.filter((e) => e.key === key).map((e) => e.value);
  }

  on(key: string): boolean {
    const v = this.get(key);
    return v !== undefined && ["true", "yes", "on", "1"].includes(toLower(v));
  }

  // 外で流す git に渡してよい、つなぎ方の設定。命令を含みうるが、readSettings が出どころを確かめてある。
  transport(): readonly Setting[] {
    return this.entries.filter((e) => /^(core\.sshcommand|ssh\.variant|(url|credential|http)\..+)$/s.test(e.key));
  }
}

const badLayout = "リポジトリの .git の形がいつもと違うため、tsumugi から git を流せません。確認してください: ";

function bad(what: string): ConflictError {
  return new ConflictError(badLayout + what);
}

// layoutOf は、本体のパスから worktree の git の置き場を引き、本体と互いに指し合うことを確かめて返す。
// worktree の .git の中身から引くと、書き換えられた指し先をたどってしまう。
export async function layoutOf(repoDir: fspath.Abs, worktree: fspath.Abs): Promise<Layout> {
  const commonDir = path.join(await realpath(repoDir.toString()), ".git");
  await requireDir(commonDir);
  for (const name of ["objects", "refs"]) await requireDir(path.join(commonDir, name));
  for (const name of ["logs", "refs/remotes", "logs/refs", "logs/refs/remotes"]) {
    await requireDir(path.join(commonDir, name), true);
  }
  await requireSelf(path.join(commonDir, "commondir"));
  const dotGit = path.join(await realpath(worktree.toString()), ".git");
  const root = path.join(commonDir, "worktrees");
  for (const name of await readdir(root).catch(() => [])) {
    const gitDir = path.join(root, name);
    if (!(await lstat(gitDir)).isDirectory()) continue;
    if ((await line(path.join(gitDir, "gitdir"))) !== dotGit) continue;
    const common = await line(path.join(gitDir, "commondir"));
    // 字面で「..」を畳むと、間にリンクを挟んで別の置き場を指せるので、OS にたどらせて比べる
    if (common === undefined || (await actual(gitDir, common)) !== commonDir) throw bad(path.join(gitDir, "commondir"));
    if ((await actual(gitDir, ".")) !== gitDir) throw bad(gitDir);
    if ((await line(dotGit)) !== `gitdir: ${gitDir}`) throw bad(dotGit);
    return { commonDir, gitDir };
  }
  throw bad(root);
}

// actual は、base から見た p の実パス。無ければ undefined。path.join は「..」を字面で畳むので使わない。
function actual(base: string, p: string): Promise<string | undefined> {
  return realpath(under(base, p)).catch(() => undefined);
}

// checkAlternates は、本体の objects の借り先(利用者が clone --reference などで作る)に、
// エージェントの書ける場所が無いことを確かめる。借り先の借り先もたどる。
export async function checkAlternates(commonDir: string, untrusted: readonly string[]): Promise<void> {
  const denied = [commonDir, ...(await Promise.all(untrusted.map((d) => real(d))))];
  let from = [path.join(commonDir, "objects")];
  // git がたどるのも 5 段まで
  for (let depth = 0; depth < 6 && from.length > 0; depth++) {
    const next: string[] = [];
    for (const objects of from) {
      const file = path.join(objects, "info", "alternates");
      const st = await lstat(file).catch(() => undefined);
      if (st === undefined) continue;
      if (!st.isFile() || st.size > 65536) throw bad(file);
      for (const l of (await readFile(file, "utf8")).split("\n")) {
        if (l === "" || l.startsWith("#")) continue;
        // " で始まるのは、特別な文字を含むパスの書き方。git clone は書かない
        if (l.startsWith('"')) throw bad(file);
        const raw = under(objects, l);
        const to = await real(raw);
        if ([path.resolve(raw), to].some((p) => denied.some((d) => within(p, d)))) throw bad(file);
        next.push(to);
      }
    }
    from = next;
  }
}

// requireDir は p がリンクでないディレクトリであることを確かめる。missing なら無くてもよい。
async function requireDir(p: string, missing = false): Promise<void> {
  const st = await lstat(p).catch(() => undefined);
  if (st === undefined ? !missing : !st.isDirectory()) throw bad(p);
}

// requireSelf は、本体の commondir が無いか、自分を指す . であることを確かめる(claude/commondir.ts が置くもの)。
async function requireSelf(p: string): Promise<void> {
  const st = await lstat(p).catch(() => undefined);
  if (st === undefined) return;
  if (!st.isFile() || st.size > 2 || (await line(p)) !== ".") throw bad(p);
}

// line は 1 行のファイルの中身。普通のファイルでないか、長すぎるか、読めなければ undefined。
async function line(p: string): Promise<string | undefined> {
  try {
    const st = await lstat(p);
    if (!st.isFile() || st.size > 8192) return undefined;
    return (await readFile(p, "utf8")).replace(/\n$/, "");
  } catch {
    return undefined;
  }
}

// 読む HEAD などの大きさの上限。update-refs は、途中の rebase が動かすブランチの分だけ行がある。
const maxHead = 1 << 20;
// 記号参照をたどる段の上限(git と同じ)。
const maxSymref = 5;

// usedBranches は、本体と全部の worktree で、チェックアウト中か、rebase か bisect の途中のブランチを返す(git branch -d が断るものと同じ)。
// ブランチが記号参照なら、指す先も、途中のものも全部入れる。
// git に聞くと、エージェントが書ける指し先をたどるので、本体の .git の決まった場所だけを直に読む。1 つでも読めなければ投げる。
export async function usedBranches(commonDir: string): Promise<string[]> {
  const root = path.join(commonDir, "worktrees");
  const refs = new Set<string>();
  for (const dir of [commonDir, ...(await readdir(root)).map((n) => path.join(root, n))]) {
    await requireDir(dir);
    const file = path.join(dir, "HEAD");
    const head = await small(file);
    if (head === undefined) throw bad(file);
    for (const ref of await chain(commonDir, file, head)) refs.add(ref);
    for (const name of ["rebase-merge", "rebase-apply"]) await requireDir(path.join(dir, name), true);
    for (const name of ["rebase-merge/head-name", "rebase-merge/update-refs", "rebase-apply/head-name"]) {
      const text = (await small(path.join(dir, name))) ?? "";
      for (const l of text.split("\n")) if (l.startsWith("refs/heads/")) refs.add(l.trimEnd());
    }
    // ここだけは refs/heads/ を付けずに書いてある。SHA のこともあるが、同じ名前のブランチを断るだけになる
    const bisect = (await small(path.join(dir, "BISECT_START"))) ?? "";
    if (bisect !== "") refs.add(`refs/heads/${bisect.trimEnd().replace(/^refs\/heads\//, "")}`);
  }
  return [...refs].map((r) => r.slice("refs/heads/".length));
}

// followed は、names のブランチと、それが記号参照のときに指す先を、途中のものも全部返す。
export async function followed(commonDir: string, names: readonly string[]): Promise<string[]> {
  const refs = await Promise.all(names.map((n) => chain(commonDir, commonDir, `ref: refs/heads/${n}`)));
  return [...new Set(refs.flat())].map(shortRef);
}

// chain は、file に書いてある text から記号参照をたどり、通った参照を返す。SHA か、ばらのファイルの無い参照で終わる
// (packed-refs に記号参照は入らない)。refs/heads/ の外に出るか、段が多すぎれば、たどれないので投げる。
async function chain(commonDir: string, file: string, text: string): Promise<string[]> {
  const refs: string[] = [];
  let [at, body] = [file, text];
  while (!/^[0-9a-f]{40}([0-9a-f]{24})?\s*$/.test(body)) {
    const ref = /^ref:\s*(refs\/heads\/\S+)\s*$/.exec(body)?.[1];
    const parts = ref?.split("/") ?? [];
    // reftable のリポでは、HEAD に本当のブランチが書かれない(refs/heads/.invalid)
    if (ref === undefined || refs.length >= maxSymref || parts.some((p) => p === "" || p.startsWith(".")))
      throw bad(at);
    refs.push(ref);
    // a という参照があれば、a/b は無い
    if (await underFile(commonDir, parts.slice(0, -1))) break;
    at = path.join(commonDir, ref);
    // 同じ名前の空のフォルダが残っていることがある
    if ((await lstat(at).catch(() => undefined))?.isDirectory()) break;
    const next = await small(at);
    if (next === undefined) break;
    body = next;
  }
  return refs;
}

// underFile は、dir から names を 1 段ずつ下りる途中に、普通のファイルがあるか。リンクなど、フォルダでもファイルでもないものがあれば投げる。
async function underFile(dir: string, names: readonly string[]): Promise<boolean> {
  let at = dir;
  for (const name of names) {
    at = path.join(at, name);
    if ((await lstat(at).catch(() => undefined))?.isFile()) return true;
    await requireDir(at, true);
  }
  return false;
}

// requireExact は、git が参照 ref を消すときに、違う名前のものまで消さないことを確かめる。refs はばらのファイル、logs は reflog を見る。
// 途中のフォルダがリンクでなく、ファイルシステムが別の書き方の名前(大文字と小文字の違いなど)を同じとみなしていないこと。
// ばらのファイルが無ければ(packed-refs だけにあれば)、git は名前を文字どおりに比べる。
export async function requireExact(commonDir: string, ref: string, of: "refs" | "logs"): Promise<void> {
  let dir = of === "logs" ? path.join(commonDir, "logs") : commonDir;
  const parts = ref.split("/");
  for (const [i, part] of parts.entries()) {
    const at = path.join(dir, part);
    const st = await lstat(at).catch(() => undefined);
    if (st === undefined) return;
    const names = await readdir(dir);
    if (!names.includes(part)) {
      const real = (await sameFile(dir, names, at))[0] ?? part;
      if (of === "logs") {
        throw new ConflictError(
          `${shortRef(ref)} を消すと、違う名前の reflog まで消えるので消せません。確認してください: ${path.join(dir, real)}`,
        );
      }
      const similar = shortRef([...parts.slice(0, i), real, ...parts.slice(i + 1)].join("/"));
      throw new NotFoundError(
        `${shortRef(ref)} はありません${real === part ? "" : `。似た名前の ${similar} があります`}`,
      );
    }
    const last = i === parts.length - 1;
    // 途中が普通のファイルなら、その先は無い
    if (st.isFile() && !last) return;
    if (!st.isDirectory() && !st.isFile()) throw bad(at);
    dir = at;
  }
}

// sameRef は、names のブランチのうち、書き方は違うが、ブランチ name と同じファイルになるものを返す。
export function sameRef(commonDir: string, name: string, names: readonly string[]): Promise<string[]> {
  const heads = path.join(commonDir, "refs", "heads");
  return sameFile(
    heads,
    names.filter((n) => n !== name),
    path.join(heads, name),
  );
}

async function sameFile(dir: string, names: readonly string[], file: string): Promise<string[]> {
  const id = async (p: string) => {
    const st = await lstat(p, { bigint: true }).catch(() => undefined);
    return st === undefined ? undefined : `${st.dev}:${st.ino}`;
  };
  const want = await id(file);
  if (want === undefined) return [];
  const ids = await Promise.all(names.map((n) => id(path.join(dir, n))));
  return names.filter((_, i) => ids[i] === want);
}

export function shortRef(ref: string): string {
  return ref.replace(/^refs\/(heads|tags)\//, "");
}

// small は小さいファイルの中身。無ければ undefined。リンクか、普通のファイルでないか、大きすぎれば投げる。
// 確かめてから読むまでに差し替えられないよう、開いたものを確かめて、上限までだけ読む。
async function small(p: string): Promise<string | undefined> {
  let f: Awaited<ReturnType<typeof open>>;
  try {
    f = await open(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw bad(p);
  }
  try {
    const buf = Buffer.alloc(maxHead + 1);
    if (!(await f.stat()).isFile()) throw bad(p);
    let size = 0;
    for (let n = -1; n !== 0 && size < buf.length; size += n)
      n = (await f.read(buf, size, buf.length - size)).bytesRead;
    if (size > maxHead) throw bad(p);
    return buf.toString("utf8", 0, size);
  } finally {
    await f.close();
  }
}

// readSettings は worktree で効く利用者の設定を読む。gitDir が undefined なら、リポの外で効くもの。
// includeIf の gitdir: で分けた名前や鍵も効くよう、worktree の本来の置き場で読む。
// 読んでよいのは、利用者とシステムの設定、本体の設定と、そこから取り込まれたものだけ。
// 取り込まれたものでも、エージェントが書ける場所(untrusted の下と、本体の .git の設定でないファイル)にあれば断る。
// 外で動くコマンドの設定が、そこのファイルを指していても断る。
export async function readSettings(
  gitDir: string | undefined,
  untrusted: readonly string[],
  signal?: AbortSignal,
): Promise<Settings> {
  // 相対の origin が何に対するものかを決めるため、作業の場所を固定する(根はリポではないとみなす)
  const cwd = gitDir ?? path.parse(homedir()).root;
  const common = gitDir === undefined ? undefined : path.dirname(path.dirname(gitDir));
  const r = await proc.run("git", ["config", "--list", "--includes", "--show-scope", "--show-origin", "-z"], {
    cwd,
    // 共通の置き場も渡し、エージェントが書ける commondir を git に読ませない
    env: gitDir === undefined || common === undefined ? {} : { GIT_DIR: gitDir, GIT_COMMON_DIR: common },
    signal: withTimeout(signal, configTimeout),
  });
  if (r.code !== 0) throw new ConflictError(`git の設定を読めません: ${r.stderr.trimEnd()}`);
  const entries: (Setting & { readonly scope: string })[] = [];
  const parts = r.stdout.split("\0");
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const scope = parts[i] ?? "";
    const from = parts[i + 1] ?? "";
    const body = parts[i + 2] ?? "";
    const at = body.indexOf("\n");
    const key = at < 0 ? body : body.slice(0, at);
    // 値の無い項目は真(git と同じ)
    const value = at < 0 ? "true" : body.slice(at + 1);
    const origin = from.startsWith("file:") ? under(cwd, from.slice("file:".length)) : "";
    entries.push({ scope, key, value, origin });
  }
  const dirs = await Promise.all(untrusted.map((d) => real(d)));
  const own = common === undefined ? [] : [path.join(common, "config"), path.join(common, "config.worktree")];
  if (gitDir !== undefined) own.push(path.join(gitDir, "config.worktree"));
  if (common !== undefined) dirs.push(common);
  // リポの設定として読まれてよいファイル。取り込む行は、取り込まれたものより先に並ぶ
  const local = new Set(await Promise.all(own.map((p) => real(p))));
  for (const e of entries) {
    if ((e.scope === "local" || e.scope === "worktree") && !local.has(await real(e.origin))) throw refused(e.origin);
    const files = [e.origin];
    // 取り込む先は、条件に合わず読まれていなくても、まだ無くても見る(あとで書かれうる)
    if (e.key === "include.path" || /^includeif\..*\.path$/s.test(e.key)) {
      const to = under(path.dirname(e.origin), expandHome(e.value));
      files.push(to);
      local.add(await real(to));
    }
    for (const f of files) {
      if (f === "") continue;
      // 字面と実体の両方で見る(リンクで隠されても、リンクそのものがエージェントの書ける場所にあっても断る)
      for (const p of [path.resolve(f), await real(f)]) {
        if (!own.includes(p) && dirs.some((d) => within(p, d))) throw refused(f);
      }
    }
  }
  const places = [...dirs, ...untrusted.map((d) => path.resolve(d))];
  for (const e of entries) {
    if (!/^(core\.sshcommand|credential\.(.+\.)?helper|gpg\.ssh\.program)$/s.test(e.key)) continue;
    const paths = commandPaths(e.value);
    // 署名のプログラムはシェルを通さず、値の全体を 1 つのパスとして起こす
    const whole = expandHome(e.value);
    if (e.key === "gpg.ssh.program" && path.isAbsolute(whole)) paths.push(whole);
    for (const p of paths) {
      if ([path.resolve(p), await real(p)].some((x) => places.some((d) => within(x, d)))) {
        throw new ConflictError(
          `git の設定 ${e.key} が、エージェントの書ける場所のファイルを使っているため、tsumugi から git を流せません: ${p}`,
        );
      }
    }
  }
  return new Settings(entries);
}

// commandPaths は、コマンドの設定の値に出てくる絶対パスを挙げる。シェルと同じく引用符とホームの書き方を読むが、
// シェルの中で組み立てられるパスまでは分からない。
export function commandPaths(value: string): string[] {
  const home = process.env["HOME"] ?? homedir();
  const words = [""];
  let quoted = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i] ?? "";
    const last = words.length - 1;
    if (c === "\\" && quoted !== "'") words[last] += value[++i] ?? "";
    else if (quoted === "" ? c === "'" || c === '"' : c === quoted) quoted = quoted === "" ? c : "";
    else if (quoted === "" && /[\s;|&<>()`]/.test(c)) words.push("");
    else words[last] += c;
  }
  const found = new Set<string>();
  for (const word of words) {
    const w = word.replaceAll(/\$HOME\b|\$\{HOME\}/g, home);
    // 語の全部と、「名前=パス」「-i/パス」や、引用符の中に書いたコマンドの中のパス
    for (const part of [w, w.replace(/^-[^/~]*/, ""), ...w.split(/[\s=:,;|&<>()`'"!]+/)]) {
      const p = part.replace(/^!/, "");
      if (p.startsWith("/") || p === "~" || p.startsWith("~/")) found.add(expandHome(p));
    }
  }
  return [...found];
}

function refused(file: string): ConflictError {
  return new ConflictError(
    `git の設定が、エージェントの書ける場所のファイルを読んでいるため、tsumugi から git を流せません: ${file}`,
  );
}

// under は、dir から見た p。「..」は畳まない(間のリンクで、字面と違う所を指しうる)。
function under(dir: string, p: string): string {
  return path.isAbsolute(p) ? p : `${dir}/${p}`;
}

function within(p: string, dir: string): boolean {
  return p === dir || p.startsWith(dir + path.sep);
}

// real は p の実パス。まだ無い要素は、ある所までの実パスに字面でつなぐ。先の無いリンクは、指す先をたどる(輪は links で止める)。
async function real(p: string, links = 0): Promise<string> {
  try {
    return await realpath(p);
  } catch {
    const dir = path.dirname(p);
    if (dir === p) return p;
    const at = path.join(await real(dir, links), path.basename(p));
    const to = await readlink(at).catch(() => undefined);
    return to === undefined || links >= 40 ? at : real(path.resolve(path.dirname(at), to), links + 1);
  }
}

// expandHome は git の設定のパスの、先頭の ~/ をホームにする。git と同じく $HOME を先に見る。
export function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? path.join(process.env["HOME"] ?? homedir(), p.slice(1)) : p;
}

// configEnv は git に環境変数で渡す設定。base(今の環境変数)に先に渡っている分があれば、その後ろに足す。
export function configEnv(
  pairs: readonly (readonly [key: string, value: string])[],
  base: Readonly<Record<string, string | undefined>> = {},
): Record<string, string> {
  const n = Number(base["GIT_CONFIG_COUNT"] ?? "0");
  const from = Number.isSafeInteger(n) && n > 0 ? n : 0;
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(from + pairs.length) };
  for (const [i, [key, value]] of pairs.entries()) {
    env[`GIT_CONFIG_KEY_${from + i}`] = key;
    env[`GIT_CONFIG_VALUE_${from + i}`] = value;
  }
  return env;
}
