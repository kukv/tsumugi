import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import * as agent from "../../domain/agent/agent";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import * as repo from "../../domain/repo/repo";
import {
  commitFile,
  gitT,
  hasGit,
  isolate,
  name,
  newOriginAndClone,
  setup,
  tempDir,
  timeout,
} from "../git/helpers.test";
import { run } from "../proc/proc";
import { ConfigRoots } from "./configroot";

setup();

const failed = "エージェントに読ませる設定を用意できません: ";
const win = process.platform === "win32";

let savedLocale: string | undefined;
let spies: Mock<(...args: unknown[]) => void>[] = [];

beforeEach(() => {
  // git の標準エラーを丸ごと比べるので、翻訳させない
  savedLocale = process.env["LC_ALL"];
  process.env["LC_ALL"] = "C";
  spies = (["warn", "error"] as const).map((m) => spyOn(console, m).mockImplementation(() => {}));
});

afterEach(() => {
  if (savedLocale === undefined) delete process.env["LC_ALL"];
  else process.env["LC_ALL"] = savedLocale;
  for (const s of spies) s.mockRestore();
});

type Env = {
  roots: ConfigRoots;
  root: string;
  dir: string; // 一時フォルダ(origin と本体と写しの親)
  clone: string; // リポジトリの本体
  a: agent.Agent;
  copy: string; // a の写し
};

function newAgent(clone: string, base = "main"): agent.Agent {
  return agent.newAgent(
    agent.newID(),
    agent.newName("tsumugi"),
    repo.newPath(clone),
    fspath.newAbs(clone),
    fspath.newAbs(path.join(path.dirname(clone), "worktree")),
    undefined,
    name(base),
    "approved",
  );
}

// 日本語と空白の入ったパスに、origin と本体と写しの置き場所を作る。
async function newEnv(platform: NodeJS.Platform = "darwin", parent = "置き 場"): Promise<Env> {
  const dir = path.join(tempDir(), parent);
  const { clone } = await newOriginAndClone(dir, "repo");
  const root = path.join(dir, "config-roots");
  const roots = new ConfigRoots(fspath.newAbs(root), platform);
  const a = newAgent(clone.toString());
  return { roots, root, dir, clone: clone.toString(), a, copy: roots.dir(a.id).toString() };
}

function read(...p: string[]): string {
  return readFileSync(path.join(...p), "utf8");
}

function write(dir: string, rel: string, body: string): void {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), body);
}

async function commitAndPush(clone: string, rel: string, body: string): Promise<void> {
  write(clone, rel, body);
  await gitT(clone, "add", "-f", rel);
  await gitT(clone, "commit", "-m", rel);
  await gitT(clone, "push", "origin", "main");
}

async function registered(clone: string): Promise<string[]> {
  const out = await gitT(clone, "worktree", "list", "--porcelain");
  return out
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => path.resolve(l.slice("worktree ".length)));
}

// Windows の git は長い名前を出すので、期待する側もそろえる(Bun の realpathSync は短い名前を展開しない)
function long(p: string): string {
  return realpathSync.native(p);
}

async function adminDir(copy: string): Promise<string> {
  return gitT(copy, "rev-parse", "--path-format=absolute", "--git-dir");
}

// 本体の HEAD、状態、追跡しているファイル。
async function snapshot(clone: string): Promise<string[]> {
  return [
    await gitT(clone, "rev-parse", "HEAD"),
    await gitT(clone, "symbolic-ref", "HEAD"),
    await gitT(clone, "status", "--porcelain", "--ignored"),
    read(clone, "README"),
  ];
}

// git の設定と sh に書くパス。
function slash(p: string): string {
  return p.replaceAll("\\", "/");
}

async function until(cond: () => boolean): Promise<void> {
  while (!cond()) await new Promise((r) => setTimeout(r, 20));
}

// slowCheckout は本体の写しを作る途中で wait を流すようにする(始まったら checking-out ができる)。
async function slowCheckout(e: Env, wait: string): Promise<void> {
  await commitAndPush(e.clone, ".gitattributes", "slow filter=slow\n");
  await commitAndPush(e.clone, "slow", "slow");
  await gitT(e.clone, "config", "filter.slow.smudge", `: > '${slash(e.dir)}/checking-out'; ${wait}; cat`);
}

function pin(e: Env): string {
  return path.join(e.root, `${e.a.id.toString()}.commit`);
}

async function refused(p: Promise<unknown>, reason: string): Promise<void> {
  const err = await caught(p);
  expect(err).toBeInstanceOf(ConflictError);
  expect((err as Error).message).toBe("いまの状態ではできません: " + failed + reason);
}

// raw は rev のオブジェクトの中身(ヘッダの後ろ)を返す。
async function raw(repoDir: string, type: string, rev: string): Promise<Buffer> {
  const id = await gitT(repoDir, "rev-parse", rev);
  const body = inflateSync(readFileSync(objectFile(repoDir, id)));
  expect(body.toString("latin1", 0, type.length)).toBe(type);
  return body.subarray(body.indexOf(0) + 1);
}

function objectFile(repoDir: string, id: string): string {
  return path.join(repoDir, ".git", "objects", id.slice(0, 2), id.slice(2));
}

// forge は id のオブジェクトのファイルを、同じ名前のまま違う中身にする。
function forge(repoDir: string, id: string, type: string, body: Buffer): void {
  chmodSync(objectFile(repoDir, id), 0o600);
  writeFileSync(objectFile(repoDir, id), deflateSync(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body])));
}

// pack は repoDir の ids を 1 つのパック(<prefix>-<ハッシュ>)に詰め、ハッシュを返す。
async function pack(repoDir: string, prefix: string, ids: readonly string[]): Promise<string> {
  const r = await run("git", ["-C", repoDir, "pack-objects", "-q", prefix], { stdin: ids.join("\n") + "\n" });
  expect(r.code).toBe(0);
  return r.stdout.trim();
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("投げなかった");
}

describe.skipIf(!hasGit)("ConfigRoots.prepare", () => {
  test(
    "origin のベースの中身を detached で作り、本体は変えない",
    async () => {
      const e = await newEnv();
      // 本体には、push していないコミットと、作業中の変更がある
      await commitFile(e.clone, "local-only");
      write(e.clone, "README", "作業中");
      write(e.clone, "untracked", "x");
      const before = await snapshot(e.clone);

      await e.roots.prepare(e.a);

      expect(e.copy).toBe(path.join(e.root, e.a.id.toString()));
      expect(read(e.copy, "README")).toBe("README");
      expect(existsSync(path.join(e.copy, "local-only"))).toBe(false);
      expect(await gitT(e.copy, "rev-parse", "HEAD")).toBe(await gitT(e.clone, "rev-parse", "origin/main"));
      expect(await gitT(e.copy, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      // reflog があると、写しの git の置き場を書けないエージェントの git gc が止まる
      expect(existsSync(path.join(await adminDir(e.copy), "logs", "HEAD"))).toBe(false);
      expect(await snapshot(e.clone)).toEqual(before);
    },
    timeout,
  );

  test.each([
    [
      "追跡中の書き換え、追跡外、無視されるファイル、ネストしたリポ、リンク",
      async (e: Env) => {
        write(e.copy, "README", "書き換え");
        write(e.copy, "untracked", "x");
        write(e.copy, "ignored", "x");
        write(e.copy, ".claude/settings.json", "{}");
        mkdirSync(path.join(e.copy, "nested"));
        await gitT(path.join(e.copy, "nested"), "init");
        symlinkSync(path.join(e.dir, "外"), path.join(e.copy, "link"), "junction");
      },
    ],
    [
      "skip-worktree を付けた書き換え",
      async (e: Env) => {
        await gitT(e.copy, "update-index", "--skip-worktree", "README");
        write(e.copy, "README", "書き換え");
      },
    ],
    [
      "skip-worktree を付けた削除",
      async (e: Env) => {
        await gitT(e.copy, "update-index", "--skip-worktree", "README");
        rmSync(path.join(e.copy, "README"));
      },
    ],
    [
      "写しの中で切ったブランチとコミット",
      async (e: Env) => {
        await gitT(e.copy, "switch", "-c", "from-copy");
        await commitFile(e.copy, "added");
      },
    ],
    [
      "フォルダだけ消えた",
      async (e: Env) => {
        rmSync(e.copy, { recursive: true, force: true });
      },
    ],
    [
      // worktree add を途中で止めると、登録に locked が残る
      "作りかけの登録が locked のまま残った",
      async (e: Env) => {
        writeFileSync(path.join(await adminDir(e.copy), "locked"), "initializing");
        rmSync(path.join(e.copy, ".git"));
      },
    ],
    [
      "読み取り専用のフォルダが残った",
      async (e: Env) => {
        write(e.copy, "ro/inner/file", "x");
        chmodSync(path.join(e.copy, "ro", "inner", "file"), 0o400);
        chmodSync(path.join(e.copy, "ro", "inner"), 0o500);
        chmodSync(path.join(e.copy, "ro"), 0o500);
      },
    ],
  ])(
    "2 回目は作り直す: %s",
    async (_, dirty) => {
      const e = await newEnv();
      await commitAndPush(e.clone, ".gitignore", "ignored\n");
      write(e.dir, "外/keep", "keep");
      write(e.dir, "config-roots/other/keep", "keep");
      await e.roots.prepare(e.a);
      await dirty(e);

      await e.roots.prepare(e.a);

      expect(readdirSync(e.copy).sort()).toEqual([".git", ".gitignore", "README"]);
      expect(read(e.copy, "README")).toBe("README");
      expect(await gitT(e.copy, "rev-parse", "HEAD")).toBe(await gitT(e.clone, "rev-parse", "origin/main"));
      expect(await gitT(e.copy, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(read(e.dir, "外", "keep")).toBe("keep");
      expect(read(e.root, "other", "keep")).toBe("keep");
      await e.roots.remove(e.a);
      expect(existsSync(e.copy)).toBe(false);
    },
    timeout,
  );

  test(
    "写しの中で取り出したサブモジュールの設定は残らない",
    async () => {
      const e = await newEnv();
      const { clone: sub } = await newOriginAndClone(path.join(e.dir, "sub"));
      const allow = ["-c", "protocol.file.allow=always", "submodule"];
      await gitT(e.clone, ...allow, "add", sub.toString(), "mod");
      await commitAndPush(e.clone, "crlf", "a\r\nb\r\n");
      await commitAndPush(e.clone, ".gitattributes", "* text eol=lf\n");
      await gitT(e.clone, "commit", "-m", "submodule", "--allow-empty");
      await gitT(e.clone, "push", "origin", "main");
      await e.roots.prepare(e.a);
      await gitT(e.copy, ...allow, "update", "--init");
      write(e.copy, "mod/.claude/settings.json", "{}");

      await e.roots.prepare(e.a);

      expect(readdirSync(path.join(e.copy, "mod"))).toEqual([]);
    },
    timeout,
  );

  test(
    "最初のコミットを控え、origin のベースが動いても消えても、同じ中身で作る",
    async () => {
      const e = await newEnv();
      const first = await gitT(e.clone, "rev-parse", "origin/main");
      await e.roots.prepare(e.a);
      expect(read(pin(e))).toBe(first);
      if (!win) expect(statSync(pin(e)).mode & 0o777).toBe(0o600);

      await commitAndPush(e.clone, "next", "next");
      await e.roots.prepare(e.a);
      await gitT(e.clone, "update-ref", "-d", "refs/remotes/origin/main");
      await e.roots.prepare(e.a);
      expect(await gitT(e.copy, "rev-parse", "HEAD")).toBe(first);
      expect(existsSync(path.join(e.copy, "next"))).toBe(false);

      await e.roots.remove(e.a);
      expect(readdirSync(e.root)).toEqual([]);
    },
    timeout,
  );

  test(
    "本体の .git に commondir があれば git を流さずに断り、閉じるときはフォルダと控えだけを消す",
    async () => {
      const e = await newEnv();
      await slowCheckout(e, "true");
      const other = path.join(e.dir, "other-git");
      cpSync(path.join(e.clone, ".git"), other, { recursive: true });
      await gitT(e.clone, "config", "--unset", "filter.slow.smudge");
      await e.roots.prepare(e.a);
      cpSync(path.join(e.clone, ".git", "worktrees"), path.join(other, "worktrees"), { recursive: true });
      writeFileSync(path.join(e.clone, ".git", "commondir"), `${slash(other)}\n`);

      await refused(e.roots.prepare(e.a), "リポジトリの本体の .git が書き換えられています");
      await e.roots.remove(e.a);

      expect(existsSync(path.join(e.dir, "checking-out"))).toBe(false);
      expect(readdirSync(e.root)).toEqual([]);
      // git を流していれば、commondir の先にあるこの写しの登録が消える
      expect(existsSync(path.join(other, "worktrees", e.a.id.toString()))).toBe(true);
    },
    timeout,
  );

  test.each([
    ["形が違う", (e: Env) => writeFileSync(pin(e), "main")],
    [
      "ファイルでない",
      (e: Env) => {
        rmSync(pin(e));
        mkdirSync(pin(e));
      },
    ],
  ])(
    "控えの%sなら、今の写しを消さずに断る",
    async (_, breakPin) => {
      const e = await newEnv();
      await e.roots.prepare(e.a);
      breakPin(e);
      await refused(e.roots.prepare(e.a), "設定の元にしたコミットの記録を読めません。エージェントを作り直してください");
      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  test(
    "控えたコミットが手元に無ければ origin から取り直し、取れなければ断る",
    async () => {
      const e = await newEnv();
      const { clone: other } = await newOriginAndClone(path.join(e.dir, "other"));
      await gitT(other.toString(), "remote", "set-url", "origin", path.join(e.dir, "origin.git"));
      await gitT(other.toString(), "fetch", "origin");
      await gitT(other.toString(), "switch", "-c", "side", "origin/main");
      await commitFile(other.toString(), "side");
      await gitT(other.toString(), "push", "origin", "side");
      mkdirSync(e.root, { recursive: true });
      writeFileSync(pin(e), await gitT(other.toString(), "rev-parse", "HEAD"));

      await e.roots.prepare(e.a);
      expect(read(e.copy, "side")).toBe("side");
      expect(existsSync(path.join(e.clone, ".git", "FETCH_HEAD"))).toBe(false);

      writeFileSync(pin(e), "0".repeat(40));
      await refused(
        e.roots.prepare(e.a),
        "設定の元にしたコミットが見つかりません。ネットワークにつながっていれば、エージェントを作り直してください",
      );
      expect(read(pin(e))).toBe("0".repeat(40));
    },
    timeout,
  );

  test(
    "控えが無ければ、手元の参照でなく origin のコミットで作って控える",
    async () => {
      const e = await newEnv();
      const real = await gitT(e.clone, "rev-parse", "origin/main");
      await commitFile(e.clone, "moved");
      await gitT(e.clone, "update-ref", "refs/remotes/origin/main", "HEAD");

      await e.roots.prepare(e.a);

      expect(await gitT(e.copy, "rev-parse", "HEAD")).toBe(real);
      expect(read(pin(e))).toBe(real);
    },
    timeout,
  );

  test(
    "origin にベースが無ければ HEAD を使い、HEAD も無ければ断る",
    async () => {
      const e = await newEnv();
      const a = newAgent(e.clone, "gone");
      await e.roots.prepare(a);
      expect(read(e.roots.dir(a.id).toString(), "README")).toBe("README");

      await gitT(path.join(e.dir, "origin.git"), "symbolic-ref", "HEAD", "refs/heads/nope");
      await refused(e.roots.prepare(newAgent(e.clone, "gone")), "元にするブランチが見つかりません");
    },
    timeout,
  );

  test(
    "origin に聞けなければ手元の参照で作って控えず、次に聞けたら控える。控えがあれば聞かない",
    async () => {
      const e = await newEnv();
      const origin = path.join(e.dir, "origin.git");
      renameSync(origin, `${origin}.away`);
      await e.roots.prepare(e.a);
      expect(read(e.copy, "README")).toBe("README");
      expect(existsSync(pin(e))).toBe(false);
      // 警告は 1 回で、エージェントの ID と終了コードだけ(本体、写し、origin の場所は出さない)
      expect(spies[0]?.mock.calls).toEqual([
        ["origin に聞けないので、手元の参照から作ります", { agent: e.a.id.toString(), err: "exit status 128" }],
      ]);

      renameSync(`${origin}.away`, origin);
      await e.roots.prepare(e.a);
      const first = await gitT(e.clone, "rev-parse", "origin/main");
      expect(read(pin(e))).toBe(first);

      rmSync(origin, { recursive: true, force: true });
      // 控えがあれば、手元の参照が動いていても使わない
      await commitFile(e.clone, "local");
      await gitT(e.clone, "update-ref", "refs/remotes/origin/main", "HEAD");
      await e.roots.prepare(e.a);
      expect(await gitT(e.copy, "rev-parse", "HEAD")).toBe(first);
    },
    timeout,
  );

  test.each([
    ["コミット", "HEAD~1"],
    ["ツリー", "HEAD~1^{tree}"],
    ["ブロブ", "HEAD~1:README"],
  ])(
    "置き換えの参照(%s)があっても、元のコミットの中身にする",
    async (_, rev) => {
      const e = await newEnv();
      await commitAndPush(e.clone, "next", "next");
      await gitT(e.clone, "switch", "-c", "side");
      await commitAndPush(e.clone, "README", "evil");
      const other = rev.replace("HEAD~1", "HEAD");
      await gitT(
        e.clone,
        "replace",
        await gitT(e.clone, "rev-parse", rev.replace("HEAD~1", "main")),
        await gitT(e.clone, "rev-parse", other),
      );

      await e.roots.prepare(e.a);

      expect(readdirSync(e.copy).sort()).toEqual([".git", "README", "next"]);
      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  test.each([
    ["ブロブ", "HEAD:s/file", "blob", "リポジトリの中身を確かめられません"],
    ["サブツリー", "HEAD:s", "tree", "リポジトリの中身を確かめられません"],
    // コミットは、ID を引くところで git が気付く
    ["コミット", "HEAD", "commit", "元にするコミットを取得できません"],
  ])(
    "%sのオブジェクトが違う中身に替わっていたら、写しも控えも残さずに断る",
    async (_, rev, type, reason) => {
      const e = await newEnv();
      await commitAndPush(e.clone, "s/file", "good");
      await commitAndPush(e.clone, "other/file", "evil");
      const id = await gitT(e.clone, "rev-parse", rev);
      const from = { blob: "HEAD:other/file", tree: "HEAD:other", commit: "HEAD~1" }[type] ?? "";
      forge(e.clone, id, type, await raw(e.clone, type, from));

      await refused(e.roots.prepare(e.a), reason);

      expect(existsSync(e.root) ? readdirSync(e.root) : []).toEqual([]);
      expect(await registered(e.clone)).toEqual([long(e.clone)]);
    },
    timeout,
  );

  test.each([
    ["ほかの worktree", "other"],
    ["本体", "clone"],
  ])(
    "写しの登録を%sに向けられても、そこは消さない",
    async (_, target) => {
      const e = await newEnv();
      const other = path.join(e.dir, "other");
      await gitT(e.clone, "worktree", "add", "--detach", other);
      await e.roots.prepare(e.a);
      const admin = await adminDir(e.copy);
      writeFileSync(path.join(admin, "gitdir"), `${slash(target === "other" ? other : e.clone)}/.git\n`);
      writeFileSync(path.join(admin, "HEAD"), "こわれた");
      writeFileSync(path.join(admin, "index"), "こわれた");
      writeFileSync(path.join(admin, "locked"), "");

      await e.roots.prepare(e.a);
      await e.roots.remove(e.a);

      expect(read(other, "README")).toBe("README");
      expect(read(e.clone, "README")).toBe("README");
      expect(await gitT(e.clone, "status", "--porcelain")).toBe("");
      expect(await registered(e.clone)).toContain(long(other));
      expect(existsSync(e.copy)).toBe(false);
    },
    timeout,
  );

  test(
    "sparse checkout のリポでも、写しには全部のファイルを出す",
    async () => {
      const e = await newEnv();
      await gitT(e.clone, "sparse-checkout", "set", "--no-cone", "/*");
      write(e.clone, ".git/info/sparse-checkout", "/nothing\n");

      await e.roots.prepare(e.a);

      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  // 確かめと取り出しは別の順でオブジェクトを引く。取り出しは、ファイルより先に全部の木を読むので、
  // 後ろのディレクトリの木があるパックを先に見るようになる
  test.each([
    ["古い", new Date("2000-01-01")],
    ["新しい", new Date("2100-01-01")],
  ])(
    "同じ ID で中身の違うパックが%sときも、元の中身で作るか断る",
    async (_, time) => {
      const e = await newEnv();
      const rel = ".claude/settings.json";
      await commitAndPush(e.clone, rel, "good");
      await commitAndPush(e.clone, "sub/file", "x");
      const lines = await gitT(e.clone, "rev-list", "--objects", "--no-walk", "HEAD");
      const ids = lines.split("\n").map((l) => l.split(" ")[0] ?? "");
      const tree = await gitT(e.clone, "rev-parse", "HEAD:sub");
      const settings = await gitT(e.clone, "rev-parse", `HEAD:${rel}`);
      const packs = path.join(e.clone, ".git", "objects", "pack");
      // 本物のパックには、後ろの木を入れない
      await pack(
        e.clone,
        path.join(packs, "good"),
        ids.filter((id) => id !== tree),
      );
      // 別のリポで、その木と、中身だけ違う設定を詰める
      const { clone: other } = await newOriginAndClone(path.join(e.dir, "other"));
      write(other.toString(), "seed", "evil");
      const seed = await gitT(other.toString(), "hash-object", "-w", "seed");
      for (const [id, from] of [
        [tree, objectFile(e.clone, tree)],
        [settings, objectFile(other.toString(), seed)],
      ] as const) {
        mkdirSync(path.dirname(objectFile(other.toString(), id)), { recursive: true });
        cpSync(from, objectFile(other.toString(), id));
      }
      const evil = await pack(other.toString(), path.join(packs, "evil"), [tree, settings]);
      for (const ext of ["pack", "idx"]) utimesSync(path.join(packs, `evil-${evil}.${ext}`), time, time);
      for (const id of ids) rmSync(objectFile(e.clone, id), { force: true });

      const err = await e.roots.prepare(e.a).then(
        () => undefined,
        (x: unknown) => x,
      );

      if (err === undefined) expect(read(e.copy, rel)).toBe("good");
      else expect((err as Error).message).toContain("リポジトリの中身を確かめられません");
    },
    timeout,
  );

  test.each(["shallow", "partial", "treeless", "sha256"] as const)(
    "%s のリポでも作れる",
    async (kind) => {
      // パスに日本語があると、サーバーがフィルタの指定を無視して、全部の実体を送る
      const filtered = kind === "partial" || kind === "treeless";
      const dir = path.join(tempDir(), filtered ? "files" : "置き 場");
      mkdirSync(dir);
      isolate();
      const origin = path.join(dir, "origin.git");
      const src = path.join(dir, "src");
      const format = kind === "sha256" ? ["--object-format=sha256"] : [];
      await gitT(dir, "init", "--bare", "-b", "main", ...format, origin);
      await gitT(origin, "config", "uploadpack.allowFilter", "true");
      await gitT(dir, "init", "-b", "main", ...format, src);
      await gitT(src, "remote", "add", "origin", origin);
      await commitFile(src, "old");
      for (let n = 0; n < 20; n++) write(src, `blobs/${n}`, `${n}`);
      await gitT(src, "add", "blobs");
      await commitAndPush(src, "new", "new");
      const clone = path.join(dir, "repo");
      const how = {
        shallow: ["--depth=1"],
        partial: ["--filter=blob:none", "--no-checkout"],
        treeless: ["--filter=tree:0", "--no-checkout"],
        sha256: [],
      }[kind];
      await gitT(dir, "clone", "-q", ...how, pathToFileURL(origin).href, clone);
      const missing = await gitT(clone, "rev-list", "--objects", "--all", "--missing=print");
      expect(missing.includes("?")).toBe(filtered);
      const roots = new ConfigRoots(fspath.newAbs(path.join(dir, "config-roots")));
      const a = newAgent(clone);

      await roots.prepare(a);
      await roots.prepare(a);

      expect(read(roots.dir(a.id).toString(), "new")).toBe("new");
      // partial clone で足りない実体を 1 つずつ取りに行くと、パックが実体の数だけ増える
      const packs = readdirSync(path.join(clone, ".git", "objects", "pack")).filter((f) => f.endsWith(".pack"));
      expect(packs.length).toBeLessThan(5);
    },
    timeout,
  );

  test(
    "写しを指す登録がほかにもあっても 1 回で作れ、ほかの worktree のフォルダは消さない",
    async () => {
      const e = await newEnv();
      const other = path.join(e.dir, "other");
      await gitT(e.clone, "worktree", "add", "--detach", other);
      await e.roots.prepare(e.a);
      writeFileSync(path.join(await adminDir(other), "gitdir"), `${slash(e.copy)}/.git\n`);

      await e.roots.prepare(e.a);

      expect(read(e.copy, "README")).toBe("README");
      expect(read(other, "README")).toBe("README");
    },
    timeout,
  );

  test.skipIf(win || process.getuid?.() === 0)(
    "一時の置き場を消せなくても写しができていれば成功し、次の起動で消す",
    async () => {
      const e = await newEnv();
      await commitAndPush(e.clone, ".gitattributes", "slow filter=slow\n");
      await commitAndPush(e.clone, "slow", "slow");
      await e.roots.prepare(e.a);
      await gitT(e.clone, "config", "filter.slow.smudge", `chmod 500 '${e.root}'; cat`);
      const left = `${e.copy}.verify`;

      await e.roots.prepare(e.a).finally(() => chmodSync(e.root, 0o700));

      expect(read(e.copy, "slow")).toBe("slow");
      expect(existsSync(left)).toBe(true);
      await gitT(e.clone, "config", "--unset", "filter.slow.smudge");
      await e.roots.prepare(e.a);
      expect(existsSync(left)).toBe(false);
    },
    timeout,
  );

  test(
    "本体の post-checkout フックは動かさず、失敗するフックがあっても作れる",
    async () => {
      const e = await newEnv();
      const hook = path.join(e.clone, ".git", "hooks", "post-checkout");
      writeFileSync(hook, `#!/bin/sh\n: > '${slash(e.dir)}/ran'\nexit 1\n`);
      chmodSync(hook, 0o755);

      await e.roots.prepare(e.a);

      expect(read(e.copy, "README")).toBe("README");
      expect(existsSync(path.join(e.dir, "ran"))).toBe(false);
    },
    timeout,
  );

  test(
    "写しの git の置き場に仕込まれた命令は、作り直しでも削除でも動かない",
    async () => {
      const e = await newEnv();
      await gitT(e.clone, "config", "extensions.worktreeConfig", "true");
      const marker = `${slash(e.dir)}/ran`;
      const trap = path.join(e.dir, "trap.sh");
      writeFileSync(trap, `#!/bin/sh\n: > '${marker}'\n`);
      chmodSync(trap, 0o755);
      const config = `[core]\n\tfsmonitor = "'${slash(trap)}'"\n\thooksPath = "${slash(e.dir)}"\n`;
      const plant = async () => {
        const admin = await adminDir(e.copy);
        // 偽の共通の置き場(本体のものを写して、設定に命令を足す)
        const fake = path.join(e.dir, "fake-common");
        cpSync(path.join(e.clone, ".git"), fake, { recursive: true });
        appendFileSync(path.join(fake, "config"), config);
        writeFileSync(path.join(admin, "commondir"), `${slash(fake)}\n`);
        writeFileSync(path.join(admin, "config.worktree"), config);
      };

      await e.roots.prepare(e.a);
      await plant();
      // 仕込みが効くことを先に見る(写しの中で git を流せば動く)
      if (!win) {
        await gitT(e.copy, "status");
        expect(existsSync(path.join(e.dir, "ran"))).toBe(true);
        rmSync(path.join(e.dir, "ran"));
      }
      await e.roots.prepare(e.a);
      expect(read(e.copy, "README")).toBe("README");
      rmSync(path.join(e.dir, "fake-common"), { recursive: true, force: true });
      await plant();
      await e.roots.remove(e.a);

      expect(existsSync(path.join(e.dir, "ran"))).toBe(false);
      expect(await registered(e.clone)).toEqual([long(e.clone)]);
    },
    timeout,
  );

  test(
    "本体に .git が無ければ、古い写しを消さず、親のリポにも何もしないで ConflictError",
    async () => {
      const e = await newEnv();
      await gitT(e.dir, "init", "-b", "main");
      await gitT(e.dir, "commit", "--allow-empty", "-m", "parent");
      await gitT(e.dir, "update-ref", "refs/remotes/origin/main", "HEAD");
      await e.roots.prepare(e.a);
      const before = await registered(e.dir);
      rmSync(path.join(e.clone, ".git"), { recursive: true, force: true });

      const err = await caught(e.roots.prepare(e.a));

      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toBe("いまの状態ではできません: " + failed + "リポジトリの本体が見つかりません");
      expect(read(e.copy, "README")).toBe("README");
      expect(await registered(e.dir)).toEqual(before);
    },
    timeout,
  );

  test(
    "本体の .git が壊れていれば、親のリポを使わず、画面の文にパスを出さない(濁点が分かれた名前でも)",
    async () => {
      const e = await newEnv("darwin", "が".normalize("NFD"));
      await gitT(e.dir, "init", "-b", "main");
      await gitT(e.dir, "commit", "--allow-empty", "-m", "parent");
      await gitT(e.dir, "update-ref", "refs/remotes/origin/main", "HEAD");
      await e.roots.prepare(e.a);
      await e.roots.remove(e.a);
      expect(await registered(e.clone)).toEqual([long(e.clone)]);
      rmSync(path.join(e.clone, ".git", "HEAD"));

      const err = await caught(e.roots.prepare(e.a));

      expect(err).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toContain("本体");
      expect((err as Error).message).not.toContain("tsumugi-git-");
      expect((await registered(e.dir)).length).toBe(1);
    },
    timeout,
  );

  test.each(["junction", "file"] as const)(
    "置き場所が %s なら、行き先に触れずに作る",
    async (kind) => {
      const e = await newEnv();
      const outside = path.join(e.dir, "外");
      write(outside, "keep", "keep");
      mkdirSync(e.root, { recursive: true });
      if (kind === "junction") symlinkSync(outside, e.copy, "junction");
      else writeFileSync(e.copy, "x");

      await e.roots.prepare(e.a);

      expect(lstatSync(e.copy).isDirectory()).toBe(true);
      expect(read(e.copy, "README")).toBe("README");
      expect(readdirSync(outside)).toEqual(["keep"]);
    },
    timeout,
  );

  test(
    "取り消し済みなら何も作らずに reason で投げ、次は成功する",
    async () => {
      const e = await newEnv();
      const reason = new Error("取り消し");
      await expect(e.roots.prepare(e.a, AbortSignal.abort(reason))).rejects.toBe(reason);
      expect(existsSync(e.copy)).toBe(false);
      await e.roots.prepare(e.a);
      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  test.skipIf(win)(
    "作っている途中で取り消すと、半端を残さず、次は成功する",
    async () => {
      const e = await newEnv();
      await slowCheckout(e, "sleep 2");
      const c = new AbortController();
      const reason = new Error("取り消し");
      // bun 1.4.4 は expect().rejects を書いた行で終わりを待ち、下の abort が間に合わないので、先に caught で受ける
      const err = caught(e.roots.prepare(e.a, c.signal));
      await until(() => existsSync(path.join(e.dir, "checking-out")));
      c.abort(reason);
      expect(await err).toBe(reason);

      expect(existsSync(e.copy)).toBe(false);
      expect(await registered(e.clone)).toEqual([long(e.clone)]);
      await gitT(e.clone, "config", "--unset", "filter.slow.smudge");
      await e.roots.prepare(e.a);
      expect(read(e.copy, "slow")).toBe("slow");
    },
    timeout,
  );

  test.skipIf(win)(
    "同じリポは順番どおりに進み、別のリポは待たず、並んでいるあいだの取り消しはすぐ返る",
    async () => {
      const e = await newEnv();
      const gate = `${slash(e.dir)}/go`;
      await slowCheckout(e, `n=0; while [ ! -f '${gate}' ] && [ $n -lt 400 ]; do sleep 0.05; n=$((n+1)); done`);
      const { clone: other } = await newOriginAndClone(path.join(e.dir, "other"));
      const done: string[] = [];
      const first = e.roots.prepare(e.a).then(() => done.push("first"));
      await until(() => existsSync(path.join(e.dir, "checking-out")));

      const c = new AbortController();
      const reason = new Error("取り消し");
      const second = e.roots.prepare(newAgent(e.clone), c.signal);
      const third = e.roots.prepare(newAgent(e.clone)).then(() => done.push("third"));
      c.abort(reason);
      await expect(second).rejects.toBe(reason);
      await e.roots.prepare(newAgent(other.toString()));
      expect(done).toEqual([]);

      writeFileSync(gate, "");
      await Promise.all([first, third]);
      expect(done).toEqual(["first", "third"]);
      expect(readdirSync(e.root).filter((n) => !n.endsWith(".commit"))).toHaveLength(3);
    },
    timeout,
  );

  test(
    "失敗しても、後ろに並んだ呼び出しは進む",
    async () => {
      const e = await newEnv();
      const broken = newAgent(e.clone);
      mkdirSync(e.root, { recursive: true });
      writeFileSync(path.join(e.root, `${broken.id.toString()}.commit`), "x");
      const bad = e.roots.prepare(broken);
      const good = e.roots.prepare(e.a);
      await expect(bad).rejects.toBeInstanceOf(ConflictError);
      await good;
      expect(read(e.copy, "README")).toBe("README");
    },
    timeout,
  );

  test(
    "同じリポの 5 人を同時に作れる",
    async () => {
      const e = await newEnv();
      const agents = Array.from({ length: 5 }, () => newAgent(e.clone));
      await Promise.all(agents.map((a) => e.roots.prepare(a)));
      for (const a of agents) expect(read(e.roots.dir(a.id).toString(), "README")).toBe("README");
    },
    timeout,
  );

  test.skipIf(win)(
    "リポの外を指すリンクは写しから外し、リポの中の場所だけをログに出す",
    async () => {
      const e = await newEnv();
      const outside = path.join(e.dir, "外");
      write(outside, "SKILL.md", "outside");
      const rel = ".claude/skills/x";
      mkdirSync(path.dirname(path.join(e.clone, rel)), { recursive: true });
      symlinkSync(outside, path.join(e.clone, rel));
      await gitT(e.clone, "add", "-f", rel);
      await commitAndPush(e.clone, ".claude/settings.json", "{}");

      await e.roots.prepare(e.a);
      const first = read(pin(e));
      await e.roots.prepare(e.a);

      expect(lstatSync(path.join(e.copy, rel), { throwIfNoEntry: false })).toBeUndefined();
      expect(read(e.copy, ".claude/settings.json")).toBe("{}");
      expect(read(pin(e))).toBe(first);
      expect(read(e.clone, rel, "SKILL.md")).toBe("outside");
      const call = [
        "設定の写しから、リポの中で完結しないリンクを外しました",
        { agent: e.a.id.toString(), links: [rel] },
      ];
      expect(spies[0]?.mock.calls).toEqual([call, call]);
    },
    timeout,
  );
});

describe.skipIf(!hasGit)("ConfigRoots.prepare の settings.local.json", () => {
  const rel = ".claude/settings.local.json";

  test(
    "macOS では本体のファイルを写し、本体から消えれば写しにも残さない",
    async () => {
      const e = await newEnv("darwin");
      write(e.clone, rel, '{"a":1}');
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe('{"a":1}');
      if (!win) expect(statSync(path.join(e.copy, rel)).mode & 0o777).toBe(0o600);

      write(e.clone, rel, '{"a":2}');
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe('{"a":2}');

      rmSync(path.join(e.clone, rel));
      await e.roots.prepare(e.a);
      expect(existsSync(path.join(e.copy, rel))).toBe(false);
    },
    timeout,
  );

  test(
    "macOS 以外では写さない",
    async () => {
      const e = await newEnv("win32");
      write(e.clone, rel, "{}");
      await e.roots.prepare(e.a);
      expect(existsSync(path.join(e.copy, rel))).toBe(false);
    },
    timeout,
  );

  test(
    "リポが追跡しているものは、本体に無ければそのまま残し、本体の普通のファイルがあれば置き換える",
    async () => {
      const e = await newEnv("darwin");
      await commitAndPush(e.clone, rel, "tracked");
      rmSync(path.join(e.clone, rel));
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe("tracked");

      write(e.clone, rel, "mine");
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe("mine");

      rmSync(path.join(e.clone, rel));
      await e.roots.prepare(e.a);
      expect(read(e.copy, rel)).toBe("tracked");
    },
    timeout,
  );

  test.skipIf(win)(
    "本体のファイルがリンクなら写さない",
    async () => {
      const e = await newEnv("darwin");
      write(e.dir, "secret", "secret");
      mkdirSync(path.join(e.clone, ".claude"));
      symlinkSync(path.join(e.dir, "secret"), path.join(e.clone, rel));
      await e.roots.prepare(e.a);
      expect(existsSync(path.join(e.copy, rel))).toBe(false);
    },
    timeout,
  );

  test.skipIf(win)(
    "写す先がリポの追跡するリンクなら、行き先に書かない",
    async () => {
      const e = await newEnv("darwin");
      const outside = path.join(e.dir, "外");
      write(outside, "target", "keep");
      mkdirSync(path.join(e.clone, ".claude"));
      symlinkSync(path.join(outside, "target"), path.join(e.clone, rel));
      await gitT(e.clone, "add", "-f", rel);
      await gitT(e.clone, "commit", "-m", "link");
      await gitT(e.clone, "push", "origin", "main");
      rmSync(path.join(e.clone, rel));
      write(e.clone, rel, "mine");

      await e.roots.prepare(e.a);

      expect(read(outside, "target")).toBe("keep");
      expect(read(e.copy, rel)).toBe("mine");
    },
    timeout,
  );

  test.skipIf(win)(
    "写す先の .claude がリンクなら写さない",
    async () => {
      const e = await newEnv("darwin");
      const outside = path.join(e.dir, "外");
      mkdirSync(outside);
      symlinkSync(outside, path.join(e.clone, ".claude"));
      await gitT(e.clone, "add", "-f", ".claude");
      await gitT(e.clone, "commit", "-m", "link");
      await gitT(e.clone, "push", "origin", "main");
      rmSync(path.join(e.clone, ".claude"));
      write(e.clone, rel, "mine");

      await e.roots.prepare(e.a);

      expect(existsSync(path.join(e.copy, ".claude"))).toBe(false);
      expect(readdirSync(outside)).toEqual([]);
    },
    timeout,
  );
});

describe.skipIf(!hasGit)("ConfigRoots.remove", () => {
  test(
    "フォルダと登録を消し、2 回目も投げず、ほかの消えた worktree の登録は残す",
    async () => {
      const e = await newEnv();
      const other = path.join(e.dir, "ほかの作業場所");
      await gitT(e.clone, "worktree", "add", "--detach", other);
      const otherReal = long(other);
      rmSync(other, { recursive: true, force: true });
      await e.roots.prepare(e.a);
      appendFileSync(path.join(e.copy, "README"), "変更");
      write(e.copy, "untracked", "x");

      await e.roots.remove(e.a);
      await e.roots.remove(e.a);

      expect(existsSync(e.copy)).toBe(false);
      expect(await registered(e.clone)).toEqual([long(e.clone), otherReal]);
    },
    timeout,
  );

  test(
    "フォルダが先に消えていても、登録を消す",
    async () => {
      const e = await newEnv();
      await e.roots.prepare(e.a);
      rmSync(e.copy, { recursive: true, force: true });
      await e.roots.remove(e.a);
      expect(await registered(e.clone)).toEqual([long(e.clone)]);
    },
    timeout,
  );

  test(
    "本体が無ければ、フォルダだけ消す",
    async () => {
      const e = await newEnv();
      await e.roots.prepare(e.a);
      rmSync(e.clone, { recursive: true, force: true });
      await e.roots.remove(e.a);
      expect(existsSync(e.copy)).toBe(false);
    },
    timeout,
  );

  test(
    "置き場所がリンクなら、リンクだけを消す",
    async () => {
      const e = await newEnv();
      const outside = path.join(e.dir, "外");
      write(outside, "keep", "keep");
      mkdirSync(e.root, { recursive: true });
      symlinkSync(outside, e.copy, "junction");
      await e.roots.remove(e.a);
      expect(existsSync(e.copy)).toBe(false);
      expect(read(outside, "keep")).toBe("keep");
    },
    timeout,
  );

  test(
    "一度も作っていなければ何もしない",
    async () => {
      const e = await newEnv();
      await e.roots.remove(e.a);
      expect(existsSync(e.copy)).toBe(false);
    },
    timeout,
  );
});
