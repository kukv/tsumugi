// worktree を、本体の objects でなく tsumugi の置き場の object だけから展開することを、本物の git で確かめる。
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { ConflictError } from "../../domain/errors";
import * as fspath from "../../domain/fspath/fspath";
import * as proc from "../proc/proc";
import * as base from "./base";
import {
  commitFile,
  Git,
  gitT,
  hasGit,
  isolate,
  name,
  newOriginAndClone,
  setup,
  tempDir,
  timeout,
} from "./helpers.test";
import * as jail from "./jail";

setup();

const it = test.skipIf(!hasGit);

const kinds = ["commit", "roottree", "subtree", "blob"] as const;
type Kind = (typeof kinds)[number];
type Ids = Readonly<Record<Kind, string>>;

const full =
  "いまの状態ではできません: 空き容量が足りないため、worktree を作れません。空きを増やしてから、やり直してください";

const loose = (objects: string, id: string) => path.join(objects, id.slice(0, 2), id.slice(2));

function overwrite(objects: string, target: string, source: string): void {
  rmSync(loose(objects, target), { force: true });
  writeFileSync(loose(objects, target), readFileSync(loose(objects, source)));
}

async function put(dir: string, file: string, body: string | Uint8Array): Promise<void> {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), body);
  await gitT(dir, "add", file);
  await gitT(dir, "commit", "-m", file);
}

type Step = "写したあと" | "作ったあと";

// gitWith は、展開の途中(step)で act を流す Git。act には置き場のパスを渡す。
function gitWith(stores: string, step: Step, act: (store: string) => void): Git {
  const exec: typeof proc.run = async (cmd, args, opts = {}) => {
    const r = await proc.run(cmd, args, opts);
    if (args.includes(step === "写したあと" ? "refs/heads/base^{commit}" : "--no-checkout")) {
      act(path.join(stores, readdirSync(stores)[0] ?? ""));
    }
    return r;
  };
  return new Git(undefined, undefined, undefined, new jail.Jailer(exec), fspath.newAbs(stores));
}

// expand は repo から worktree を作り、その場所とエラーを返す。置き場が残っていないことも、いつも確かめる。
async function expand(repo: string, stores = tempDir(), g = gitWith(stores, "写したあと", () => {}), at = tempDir()) {
  const wt = path.join(at, "wt");
  const error = await g.addDetachedWorktree(fspath.newAbs(repo), fspath.newAbs(wt), name("main")).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(readdirSync(stores)).toEqual([]);
  if (error !== undefined) {
    expect(existsSync(wt)).toBe(false);
    expect(await gitT(repo, "worktree", "list", "--porcelain")).not.toContain("/wt");
  }
  return { wt, error, body: (file: string) => readFileSync(path.join(wt, file), "utf8") };
}

describe("展開で読む object", () => {
  // good は origin にあるコミット、other は本体にだけある、形の正しい別のコミットの object。
  async function prepare() {
    const { clone } = await newOriginAndClone();
    const repo = clone.toString();
    const ids = async (): Promise<Ids> => ({
      commit: await gitT(repo, "rev-parse", "HEAD"),
      roottree: await gitT(repo, "rev-parse", "HEAD^{tree}"),
      subtree: await gitT(repo, "rev-parse", "HEAD:sub"),
      blob: await gitT(repo, "rev-parse", "HEAD:sub/f"),
    });
    await put(repo, "sub/f", "GOOD");
    await gitT(repo, "push", "origin", "main");
    const good = await ids();
    await put(repo, "sub/f", "OTHER");
    return { repo, good, other: await ids(), own: path.join(repo, ".git", "objects"), stores: tempDir() };
  }

  for (const kind of kinds) {
    it(
      `写したあとに本体の ${kind} を差し替えても、写した中身を展開する`,
      async () => {
        const e = await prepare();
        const g = gitWith(e.stores, "写したあと", () => overwrite(e.own, e.good[kind], e.other[kind]));
        const got = await expand(e.repo, e.stores, g);
        expect(got.error).toBeUndefined();
        expect(got.body("sub/f")).toBe("GOOD");
      },
      timeout,
    );

    it(
      `置き場に ${kind} が足りなければ、本体に別の中身があっても読まずに失敗し、何も残さない`,
      async () => {
        const e = await prepare();
        const g = gitWith(e.stores, "写したあと", (store) => {
          rmSync(loose(path.join(store, "objects"), e.good[kind]));
          overwrite(e.own, e.good[kind], e.other[kind]);
        });
        const { error } = await expand(e.repo, e.stores, g);
        expect(error).toBeInstanceOf(Error);
        // blob だけが足りないとき、git の checkout は終了コード 0 で終わる
        if (kind === "blob") {
          expect(error).toBeInstanceOf(ConflictError);
          expect((error as Error).message).toBe(
            'いまの状態ではできません: worktree に書けなかったファイルがあります: "sub/f"',
          );
        }
      },
      timeout,
    );
  }

  it(
    "途中で HEAD を本体にだけあるコミットに変えられたら、失敗する",
    async () => {
      const e = await prepare();
      const head = path.join(e.repo, ".git", "worktrees", "wt", "HEAD");
      const g = gitWith(e.stores, "作ったあと", () => writeFileSync(head, `${e.other.commit}\n`));
      expect((await expand(e.repo, e.stores, g)).error).toBeInstanceOf(Error);
    },
    timeout,
  );

  it(
    "展開したあとは、本体の object で履歴が見え、コミットできる",
    async () => {
      const e = await prepare();
      const { wt } = await expand(e.repo);
      expect(await gitT(wt, "status", "--porcelain")).toBe("");
      expect(await gitT(wt, "log", "--format=%s")).toBe("sub/f\nREADME");
      await commitFile(wt, "new");
      expect(await gitT(wt, "log", "--format=%s")).toBe("new\nsub/f\nREADME");
      await gitT(e.repo, "fsck", "--full");
    },
    timeout,
  );

  it(
    "置き場を渡されていなければ、本体から展開せずに失敗する",
    async () => {
      const { clone } = await newOriginAndClone();
      const { Git: Bare } = await import("./git");
      const wt = fspath.newAbs(path.join(tempDir(), "wt"));
      await expect(new Bare().addDetachedWorktree(clone, wt, name("main"))).rejects.toThrow(
        "展開に使う置き場がありません",
      );
    },
    timeout,
  );
});

describe("リポの形", () => {
  // origin は sub/f を持つ裸のリポ。
  async function origin(...init: string[]) {
    isolate();
    const root = tempDir();
    const src = path.join(root, "src");
    await gitT(root, "init", "-q", "-b", "main", ...init, src);
    await commitFile(src, "README");
    await put(src, "sub/f", "GOOD");
    await gitT(src, "config", "uploadpack.allowFilter", "true");
    await gitT(src, "config", "uploadpack.allowAnySHA1InWant", "true");
    return { root, src, url: Bun.pathToFileURL(src).href, repo: path.join(root, "作業 元") };
  }
  async function works(repo: string) {
    const got = await expand(repo);
    expect(got.error).toBeUndefined();
    expect(got.body("sub/f")).toBe("GOOD");
    expect(await gitT(got.wt, "status", "--porcelain")).toBe("");
  }

  for (const [what, args] of [
    ["浅い clone", ["--depth=1"]],
    ["部分 clone(blob なし)", ["--filter=blob:none", "--no-checkout"]],
    ["部分 clone(tree なし)", ["--filter=tree:0", "--no-checkout"]],
  ] as const) {
    it(
      what,
      async () => {
        const o = await origin();
        await gitT(o.root, "clone", "-q", ...args, o.url, o.repo);
        await works(o.repo);
      },
      timeout,
    );
  }

  it(
    "借り先(alternates)のある clone",
    async () => {
      const o = await origin();
      await gitT(o.root, "clone", "-q", "--reference", o.src, o.url, o.repo);
      expect(existsSync(path.join(o.repo, ".git", "objects", "info", "alternates"))).toBe(true);
      await works(o.repo);
    },
    timeout,
  );

  it(
    "SHA-256 のリポ",
    async () => {
      const o = await origin("--object-format=sha256");
      await gitT(o.root, "clone", "-q", o.url, o.repo);
      await works(o.repo);
    },
    timeout,
  );

  it(
    "refs/replace で別の中身を見せていても、元の中身を展開する",
    async () => {
      const o = await origin();
      await gitT(o.root, "clone", "-q", o.url, o.repo);
      await gitT(o.repo, "replace", "HEAD:sub/f", "HEAD:README");
      const got = await expand(o.repo);
      expect(got.error).toBeUndefined();
      expect(got.body("sub/f")).toBe("GOOD");
    },
    timeout,
  );

  it(
    "sparse-checkout で外したファイルを、書けなかったものと取り違えない",
    async () => {
      const o = await origin();
      await put(o.src, "other/g", "外すもの");
      await gitT(o.root, "clone", "-q", o.url, o.repo);
      await gitT(o.repo, "sparse-checkout", "set", "sub");
      const got = await expand(o.repo);
      expect(got.error).toBeUndefined();
      expect(got.body("sub/f")).toBe("GOOD");
      expect(existsSync(path.join(got.wt, "other"))).toBe(false);
    },
    timeout,
  );
});

// 部分 clone では、足りない object を取る git が、本体の設定の sshCommand などを外で動かす。
describe.skipIf(process.platform === "win32")("部分 clone での origin とのやり取り", () => {
  // 環境変数の GIT_SSH_COMMAND は core.sshCommand より優先されるので、あれば外す
  const saved = process.env["GIT_SSH_COMMAND"];
  beforeEach(() => {
    delete process.env["GIT_SSH_COMMAND"];
  });
  afterEach(() => {
    if (saved !== undefined) process.env["GIT_SSH_COMMAND"] = saved;
  });

  // prepare は、つながった回数を calls に残す sshCommand を使う、blob の無い部分 clone を作る。
  async function prepare() {
    const { origin } = await newOriginAndClone();
    await gitT(origin.toString(), "config", "uploadpack.allowFilter", "true");
    await gitT(origin.toString(), "config", "uploadpack.allowAnySHA1InWant", "true");
    const tools = tempDir();
    const log = path.join(tools, "log");
    const ssh = path.join(tools, "ssh.sh");
    writeFileSync(log, "");
    writeFileSync(ssh, `#!/bin/sh\necho x >>'${log}'\nfor last; do :; done\nexec sh -c "$last"\n`, { mode: 0o755 });
    const repo = path.join(tempDir(), "partial");
    const config = ["-c", `core.sshCommand=${ssh}`, "-c", "ssh.variant=ssh"];
    const args = ["clone", "-q", "--filter=blob:none", "--no-checkout", `ssh://host.invalid${origin.toString()}`, repo];
    await gitT(tools, ...config, ...args);
    await gitT(repo, "config", "core.sshCommand", ssh);
    await gitT(repo, "config", "ssh.variant", "ssh");
    return { repo, tools, calls: () => readFileSync(log, "utf8").length };
  }

  it(
    "写すときだけ取りに行き、展開では取りに行かない",
    async () => {
      const e = await prepare();
      const stores = tempDir();
      let copied = 0;
      const got = await expand(
        e.repo,
        stores,
        gitWith(stores, "写したあと", () => (copied = e.calls())),
      );
      expect(got.error).toBeUndefined();
      expect(got.body("README")).toBe("README");
      expect(copied).toBeGreaterThan(0);
      expect(e.calls()).toBe(copied);
    },
    timeout,
  );

  it(
    "置き場に足りないものがあっても、展開では取りに行かずに失敗する",
    async () => {
      const e = await prepare();
      const blob = await gitT(e.repo, "rev-parse", "HEAD:README");
      const stores = tempDir();
      let copied = 0;
      const g = gitWith(stores, "写したあと", (store) => {
        copied = e.calls();
        rmSync(loose(path.join(store, "objects"), blob));
      });
      expect((await expand(e.repo, stores, g)).error).toBeInstanceOf(ConflictError);
      expect(e.calls()).toBe(copied);
    },
    timeout,
  );

  it(
    "写す直前に、つなぐ設定がエージェントの書ける場所を指していれば、取りに行かずに断る",
    async () => {
      const e = await prepare();
      const stores = tempDir();
      let fetched = 0;
      let places: string[] = [];
      const exec: typeof proc.run = async (cmd, args, opts = {}) => {
        const r = await proc.run(cmd, args, opts);
        if (args.includes("fetch") && !args.includes("--depth=1")) {
          fetched = e.calls();
          places = [e.tools];
        }
        return r;
      };
      const g = new Git(undefined, undefined, async () => places, new jail.Jailer(exec), fspath.newAbs(stores));
      const { error } = await expand(e.repo, stores, g);
      expect((error as Error).message).toContain("git の設定 core.sshCommand が、エージェントの書ける場所の");
      expect(fetched).toBeGreaterThan(0);
      expect(e.calls()).toBe(fetched);
    },
    timeout,
  );
});

describe.skipIf(process.platform === "win32")("部分 clone で足りない object を取るとき", () => {
  async function partial() {
    const { origin } = await newOriginAndClone();
    await gitT(origin.toString(), "config", "uploadpack.allowFilter", "true");
    const repo = path.join(tempDir(), "partial");
    const url = Bun.pathToFileURL(origin.toString()).href;
    await gitT(tempDir(), "clone", "-q", "--filter=blob:none", "--no-checkout", url, repo);
    return repo;
  }

  it(
    "エージェントの書ける場所を指すフックを動かさない",
    async () => {
      const repo = await partial();
      const agent = tempDir();
      const log = path.join(agent, "ran");
      const names = ["reference-transaction", "post-checkout", "pre-auto-gc", "post-index-change", "post-rewrite"];
      for (const n of names) {
        writeFileSync(path.join(agent, n), `#!/bin/sh\necho ${n} >>'${log}'\n`, { mode: 0o755 });
      }
      await gitT(repo, "config", "core.hooksPath", agent);
      const stores = tempDir();
      const g = new Git(undefined, undefined, async () => [agent], undefined, fspath.newAbs(stores));
      const got = await expand(repo, stores, g);
      expect(got.error).toBeUndefined();
      expect(got.body("README")).toBe("README");
      expect(existsSync(log)).toBe(false);
    },
    timeout,
  );

  it(
    "写しは置き場だけを書ける包みで流し、取りに行く git には時間の上限を付ける",
    async () => {
      const repo = await partial();
      const stores = tempDir();
      const calls: { line: string; env: Readonly<Record<string, string>>; limited: boolean }[] = [];
      const exec: typeof proc.run = (cmd, args, opts = {}) => {
        calls.push({ line: args.join(" "), env: opts.env ?? {}, limited: opts.signal !== undefined });
        return proc.run(cmd, args, opts);
      };
      const g = new Git(undefined, undefined, undefined, new jail.Jailer(exec), fspath.newAbs(stores));
      expect((await expand(repo, stores, g)).error).toBeUndefined();
      expect(calls.filter((c) => c.line.includes("--stdin")).map((c) => c.limited)).toEqual([true]);
      const copy = calls.filter((c) => c.line.includes("--depth=1"));
      expect(copy.map((c) => c.env["GIT_NO_LAZY_FETCH"])).toEqual(["1"]);
    },
    timeout,
  );
});

describe("利用者の環境", () => {
  it(
    "safe.bareRepository=explicit でも作れる",
    async () => {
      const { clone } = await newOriginAndClone();
      const config = path.join(tempDir(), "gitconfig");
      writeFileSync(config, "[safe]\n\tbareRepository = explicit\n");
      const saved = process.env["GIT_CONFIG_GLOBAL"];
      process.env["GIT_CONFIG_GLOBAL"] = config;
      try {
        // 効いていることの確かめ。名指ししない裸のリポは断られる
        const bare = path.join(path.dirname(clone.toString()), "origin.git");
        await expect(gitT(bare, "rev-parse", "HEAD")).rejects.toThrow("safe.bareRepository");
        expect((await expand(clone.toString())).error).toBeUndefined();
      } finally {
        process.env["GIT_CONFIG_GLOBAL"] = saved;
      }
    },
    timeout,
  );

  // smudge を sh の script にした filter を持つリポから展開し、できた f の中身を返す。
  async function filtered(script: string) {
    const { clone } = await newOriginAndClone();
    const repo = clone.toString();
    await put(repo, ".gitattributes", "f filter=x\n");
    await put(repo, "f", "GOOD\n");
    await gitT(repo, "push", "origin", "main");
    const file = path.join(tempDir(), "smudge.sh").replaceAll("\\", "/");
    writeFileSync(file, script);
    await gitT(repo, "config", "filter.x.smudge", `sh '${file}'`);
    return expand(repo);
  }

  it(
    "成功した filter が標準エラーに容量不足の文を書いても、失敗にしない",
    async () => {
      const got = await filtered("echo 'cache: No space left on device' >&2\ncat\n");
      expect(got.error).toBeUndefined();
      expect(got.body("f")).toBe("GOOD\n");
    },
    timeout,
  );

  it(
    "LC_ALL があっても git の文は英語にし、filter の文字の扱いは変えない",
    async () => {
      const saved = process.env["LC_ALL"];
      process.env["LC_ALL"] = "ja_JP.UTF-8";
      try {
        const got = await filtered('echo "[$LC_ALL][$LC_CTYPE][$LC_MESSAGES]"\n');
        expect(got.error).toBeUndefined();
        expect(got.body("f")).toBe("[][ja_JP.UTF-8][C]\n");
      } finally {
        if (saved === undefined) delete process.env["LC_ALL"];
        else process.env["LC_ALL"] = saved;
      }
    },
    timeout,
  );
});

// 小さい領域は CI で作り、環境変数で渡す。
describe.skipIf(!process.env["TSUMUGI_SMALL_FS"])("空き容量が足りないとき", () => {
  const small = () => mkdtempSync(path.join(process.env["TSUMUGI_SMALL_FS"] ?? "", "t-"));
  // 圧縮しても縮まない中身。合わせて 20 MiB で、小さい領域(8 MiB ほど)に収まらない
  const noise = (chunks: number) =>
    Buffer.concat(Array.from({ length: chunks }, () => crypto.getRandomValues(new Uint8Array(65_536))));
  for (const [where, files] of [
    ["置き場", 1],
    ["worktree(大きい 1 つのファイル)", 1],
    ["worktree(たくさんのファイル)", 40],
  ] as const) {
    it(
      `${where}で足りなければ、足りないと分かる文で失敗する`,
      async () => {
        const { clone } = await newOriginAndClone();
        const repo = clone.toString();
        for (let i = 0; i < files; i++) writeFileSync(path.join(repo, `big${i}`), noise(320 / files));
        await gitT(repo, "add", ".");
        await gitT(repo, "commit", "-m", "big");
        await gitT(repo, "push", "origin", "main");
        const dir = small();
        try {
          const got = where === "置き場" ? await expand(repo, dir) : await expand(repo, undefined, undefined, dir);
          expect(got.error).toBeInstanceOf(ConflictError);
          const { message } = got.error as Error;
          if (where === "置き場") expect(message).toBe(full);
          // git が理由を出さないので、書けなかったファイルを添えて、空き容量の不足かもしれないと知らせる
          else
            expect(message).toMatch(
              /書けなかったファイルがあります: "big\d+".*。空き容量が足りないおそれがあります。空きを/,
            );
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
      timeout,
    );
  }
});

test("落ちて残った置き場は、古いものだけを消す", async () => {
  const dir = tempDir();
  for (const n of ["base-old", "base-new", "other"]) mkdirSync(path.join(dir, n));
  const past = new Date(Date.now() - 25 * 60 * 60 * 1000);
  for (const n of ["base-old", "other"]) utimesSync(path.join(dir, n), past, past);
  await base.sweep(fspath.newAbs(dir));
  expect(readdirSync(dir).sort()).toEqual(["base-new", "other"]);
  await base.sweep(fspath.newAbs(path.join(dir, "無い")));
});
