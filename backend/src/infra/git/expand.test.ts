// worktree を、本体の objects でなく別の置き場の object だけから展開できることを、本物の git で固定する。
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runEnv } from "./git";
import { commitFile, gitT, hasGit, newOriginAndClone, setup, tempDir, timeout } from "./helpers.test";

setup();

const it = test.skipIf(!hasGit);

const kinds = ["commit", "roottree", "subtree", "blob"] as const;
type Kind = (typeof kinds)[number];
type Ids = Readonly<Record<Kind, string>>;

async function idsOf(dir: string, rev: string): Promise<Ids> {
  return {
    commit: await gitT(dir, "rev-parse", rev),
    roottree: await gitT(dir, "rev-parse", `${rev}^{tree}`),
    subtree: await gitT(dir, "rev-parse", `${rev}:sub`),
    blob: await gitT(dir, "rev-parse", `${rev}:sub/f`),
  };
}

const loose = (objects: string, id: string) => path.join(objects, id.slice(0, 2), id.slice(2));

function overwrite(objects: string, target: string, source: string): void {
  rmSync(loose(objects, target), { force: true });
  writeFileSync(loose(objects, target), readFileSync(loose(objects, source)));
}

// prepare は、元にするコミット(good)だけを写した置き場と、本体にだけある別のコミット(other)を作る。
async function prepare() {
  const { clone } = await newOriginAndClone();
  const repo = clone.toString();
  const put = async (body: string) => {
    mkdirSync(path.join(repo, "sub"), { recursive: true });
    writeFileSync(path.join(repo, "sub", "f"), body);
    await gitT(repo, "add", "sub/f");
    await gitT(repo, "commit", "-m", body);
    return idsOf(repo, "HEAD");
  };
  const good = await put("GOOD");
  const other = await put("OTHER");
  const root = tempDir();
  const store = path.join(root, "置き 場");
  await gitT(root, "init", "--bare", store);
  const copy = ["fetch", "--depth=1", "--no-tags", "--no-write-fetch-head", repo, `${good.commit}:refs/heads/base`];
  await gitT(store, "-c", "protocol.version=2", ...copy);
  const objects = path.join(store, "objects");
  const wt = path.join(root, "wt");
  const env = { GIT_OBJECT_DIRECTORY: objects, GIT_NO_REPLACE_OBJECTS: "1" };
  return {
    repo,
    good,
    other,
    store,
    objects,
    wt,
    own: path.join(repo, ".git", "objects"),
    add: (e: Readonly<Record<string, string>> = env) =>
      runEnv(e, ["-C", repo, "worktree", "add", "--no-checkout", "--detach", wt, good.commit]),
    checkout: (e: Readonly<Record<string, string>> = env) => runEnv(e, ["-C", wt, "checkout"]),
    body: () => (existsSync(path.join(wt, "sub", "f")) ? readFileSync(path.join(wt, "sub", "f"), "utf8") : undefined),
  };
}

const failed = (p: Promise<unknown>) =>
  p.then(
    () => false,
    () => true,
  );

describe("置き場からの展開", () => {
  it(
    "展開でき、そのあとは本体の objects で log とコミットができる",
    async () => {
      const e = await prepare();
      expect(await gitT(e.store, "rev-parse", "refs/heads/base")).toBe(e.good.commit);
      await e.add();
      await e.checkout();
      expect(e.body()).toBe("GOOD");
      expect(await gitT(e.wt, "status", "--porcelain")).toBe("");
      expect(await gitT(e.wt, "log", "--format=%s")).toBe("GOOD\nREADME");
      await commitFile(e.wt, "new");
      expect(await gitT(e.wt, "log", "--format=%s")).toBe("new\nGOOD\nREADME");
      expect(await gitT(e.wt, "status", "--porcelain")).toBe("");
      await gitT(e.repo, "fsck", "--full");
    },
    timeout,
  );

  for (const kind of kinds) {
    it(
      `写したあとに本体の ${kind} を差し替えても、写した中身を展開する`,
      async () => {
        const e = await prepare();
        await e.add();
        overwrite(e.own, e.good[kind], e.other[kind]);
        await e.checkout();
        expect(e.body()).toBe("GOOD");
      },
      timeout,
    );

    it(
      `置き場を使わなければ、差し替えた ${kind} が読まれる(上のテストが効いていること)`,
      async () => {
        const e = await prepare();
        await e.add({});
        overwrite(e.own, e.good[kind], e.other[kind]);
        const threw = await failed(e.checkout({}));
        expect(threw || e.body() !== "GOOD").toBe(true);
      },
      timeout,
    );

    it(
      `置き場に ${kind} が無ければ展開されず、本体に差し替えたものがあっても読まない`,
      async () => {
        const e = await prepare();
        rmSync(loose(e.objects, e.good[kind]));
        overwrite(e.own, e.good[kind], e.other[kind]);
        const done = e.add().then(() => e.checkout());
        // blob だけが無いとき、git は終了コード 0 で終わり、書けなかったファイルを標準出力に「D」で挙げる
        if (kind === "blob") expect(await done).toBe("D\tsub/f\n");
        else expect(await failed(done)).toBe(true);
        expect(e.body()).toBeUndefined();
      },
      timeout,
    );
  }

  it(
    "途中で HEAD を本体にだけあるコミットに変えられたら、失敗する",
    async () => {
      const e = await prepare();
      await e.add();
      writeFileSync(path.join(e.repo, ".git", "worktrees", "wt", "HEAD"), `${e.other.commit}\n`);
      expect(await failed(e.checkout())).toBe(true);
      expect(e.body()).toBeUndefined();
    },
    timeout,
  );
});
