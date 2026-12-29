// worktree を、本体の objects でなく tsumugi の置き場の object だけから展開することを、本物の git で確かめる。
import { describe, expect, test } from "bun:test";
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
          expect((got.error as Error).message).toBe(full);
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
